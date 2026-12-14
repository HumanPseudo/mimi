import { and, desc, eq } from "drizzle-orm";
import { tables, type History } from "./history";
import type { ApprovalRequest } from "./middleware";
import { redactDeep } from "./redact";

/**
 * Approvals asked outside a terminal: the request is recorded, someone decides
 * in the dashboard, and the tool call waits in this process until then (or the
 * timeout, or the run's abort). The table keeps the decisions for the audit.
 */

type Status = "pending" | "approved" | "denied" | "expired";
const waiting = new Map<string, (status: Status) => void>();

export type ApprovalRow = typeof tables.approvalRequests.$inferSelect;

export function awaitApproval(db: History, runId: string | null, req: ApprovalRequest, onRequest?: (row: ApprovalRow) => void): Promise<boolean> {
  const row: ApprovalRow = {
    id: `apr_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
    runId,
    toolName: req.toolName,
    argsJson: JSON.stringify(redactDeep(req.input ?? {})),
    reason: req.reason,
    status: "pending",
    requestedAt: new Date(),
    decidedAt: null,
  };
  db.insert(tables.approvalRequests).values(row).run();
  return new Promise((resolve) => {
    const finish = (status: Status) => {
      if (!waiting.has(row.id)) return;
      waiting.delete(row.id);
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      db.update(tables.approvalRequests).set({ status, decidedAt: new Date() }).where(eq(tables.approvalRequests.id, row.id)).run();
      resolve(status === "approved");
    };
    const onAbort = () => finish("expired");
    const timer = setTimeout(() => finish("expired"), req.timeoutMs);
    waiting.set(row.id, finish);
    req.signal?.addEventListener("abort", onAbort, { once: true });
    onRequest?.(row);
  });
}

/** False when the request is unknown, already decided, or waits in another process. */
export function decideApproval(id: string, approve: boolean): boolean {
  const finish = waiting.get(id);
  if (!finish) return false;
  finish(approve ? "approved" : "denied");
  return true;
}

/** Requests left pending by a process that ended can no longer be answered. */
export function expireStaleApprovals(db: History) {
  db.update(tables.approvalRequests).set({ status: "expired", decidedAt: new Date() }).where(eq(tables.approvalRequests.status, "pending")).run();
}

export function listApprovals(db: History, filter: { status?: Status; runId?: string } = {}): ApprovalRow[] {
  return db
    .select()
    .from(tables.approvalRequests)
    .where(
      and(
        filter.status ? eq(tables.approvalRequests.status, filter.status) : undefined,
        filter.runId ? eq(tables.approvalRequests.runId, filter.runId) : undefined,
      ),
    )
    .orderBy(desc(tables.approvalRequests.requestedAt))
    .limit(100)
    .all();
}
