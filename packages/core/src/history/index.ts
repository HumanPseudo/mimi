import { Database } from "bun:sqlite";
import { and, desc, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { mimiHome } from "../files";
import { redactDeep, redactText } from "../redact";
import type { Workspace } from "../workspace";
import * as schema from "./schema";

export * as tables from "./schema";
export type History = ReturnType<typeof openHistory>;

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** ~/.mimi/mimi.db, shared by the CLI and the API (WAL: both can have it open). */
export function openHistory(file = process.env.MIMI_DB ?? join(mimiHome(), "mimi.db")) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const sqlite = new Database(file, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: join(import.meta.dir, "../../drizzle") });
  return db;
}

export function registerWorkspace(db: History, ws: Workspace): string {
  const now = new Date();
  const existing = db.select().from(schema.workspaces).where(eq(schema.workspaces.path, ws.path)).get();
  if (existing) {
    db.update(schema.workspaces).set({ lastOpenedAt: now, name: ws.name }).where(eq(schema.workspaces.id, existing.id)).run();
    return existing.id;
  }
  const wid = id("ws");
  db.insert(schema.workspaces).values({ id: wid, path: ws.path, name: ws.name, createdAt: now, lastOpenedAt: now }).run();
  return wid;
}

export function findWorkspace(db: History, idOrPath: string) {
  return (
    db.select().from(schema.workspaces).where(eq(schema.workspaces.id, idOrPath)).get() ??
    db.select().from(schema.workspaces).where(eq(schema.workspaces.path, idOrPath)).get()
  );
}

export type RunStart = Omit<typeof schema.runs.$inferInsert, "id" | "status" | "startedAt">;

export function startRun(db: History, run: RunStart): string {
  const rid = id("run");
  db.insert(schema.runs).values({ ...run, id: rid, status: "running", startedAt: new Date() }).run();
  return rid;
}

export function finishRun(db: History, runId: string, end: { status: "done" | "failed" | "cancelled"; output?: string | null; error?: string | null }) {
  db.update(schema.runs).set({ ...end, endedAt: new Date() }).where(eq(schema.runs.id, runId)).run();
}

/** Merges fields into the run's metaJson (output checks, delegation). */
export function mergeRunMeta(db: History, runId: string, fields: Record<string, unknown>) {
  const row = db.select({ meta: schema.runs.metaJson }).from(schema.runs).where(eq(schema.runs.id, runId)).get();
  if (!row) return;
  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(row.meta ?? "{}") ?? {};
  } catch {}
  db.update(schema.runs).set({ metaJson: JSON.stringify({ ...meta, ...fields }) }).where(eq(schema.runs.id, runId)).run();
}

/** A chat run that gets another message is running again. */
export function reopenRun(db: History, runId: string) {
  db.update(schema.runs).set({ status: "running", endedAt: null, error: null }).where(eq(schema.runs.id, runId)).run();
}

/**
 * Whether opening without localOnly is a downgrade the user must confirm (.mimi/
 * is writable by the agent): the workspace's last run was local-only because of
 * the workspace config, or this agent's last run was because of its own file.
 * Local-only that came from a chain step or a parent run is not a setting that
 * can disappear. Runs from before `localOnlyFrom` count as the workspace's.
 */
export function lastRunWasLocalOnly(db: History, workspaceId: string, agent?: string): boolean {
  const from = (r: { localOnly: boolean; metaJson: string | null } | undefined): string[] => {
    if (!r?.localOnly) return [];
    try {
      const meta = JSON.parse(r.metaJson ?? "{}");
      return Array.isArray(meta?.localOnlyFrom) ? meta.localOnlyFrom : ["workspace"];
    } catch {
      return ["workspace"];
    }
  };
  const cols = { localOnly: schema.runs.localOnly, metaJson: schema.runs.metaJson };
  const roots = and(eq(schema.runs.workspaceId, workspaceId), isNull(schema.runs.parentRunId));
  const last = db.select(cols).from(schema.runs).where(roots).orderBy(desc(schema.runs.startedAt)).limit(1).get();
  if (from(last).includes("workspace")) return true;
  if (!agent) return false;
  const mine = db.select(cols).from(schema.runs).where(and(eq(schema.runs.workspaceId, workspaceId), eq(schema.runs.agent, agent))).orderBy(desc(schema.runs.startedAt)).limit(1).get();
  return from(mine).includes("agent");
}

export function logSecretAccess(db: History, secret: string, runId: string | null = null) {
  db.insert(schema.secretAccessLog).values({ id: id("sa"), secret, runId, accessedAt: new Date() }).run();
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p: any) => (p?.type === "text" && typeof p.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("\n");
}

// Everything stored goes through the redactor: a key a model echoed or a tool printed is masked.
const json = (v: unknown) => {
  try {
    return JSON.stringify(redactDeep(v));
  } catch {
    return JSON.stringify(String(v));
  }
};

type Subscribable = { subscribe(listener: (event: any) => void): () => void };

/**
 * Records every finished message, tool call and model usage of a Pi session
 * into the run, turn by turn. The first user message becomes the run input.
 * Returns the unsubscribe function.
 */
export function recordSession(db: History, runId: string, session: Subscribable, accountOf: (piProvider: string) => string = (p) => p): () => void {
  let inputSet = Boolean(db.select({ input: schema.runs.input }).from(schema.runs).where(eq(schema.runs.id, runId)).get()?.input);
  let seq = db.select({ seq: schema.messages.seq }).from(schema.messages).where(eq(schema.messages.runId, runId)).orderBy(desc(schema.messages.seq)).limit(1).get()?.seq ?? 0;
  // The provider's call id is not unique: some servers repeat "call_0" or "c1" in every
  // run (or turn), and as the row's key it hid every call after the first one.
  const open = new Map<string, string>();

  return session.subscribe((event) => {
    if (event.type === "message_end") {
      const m = event.message;
      const text = redactText(textOf(m?.content));
      seq += 1;
      db.insert(schema.messages)
        .values({ id: id("msg"), runId, seq, role: String(m?.role ?? "unknown"), content: text || null, contentJson: json(m), createdAt: new Date() })
        .run();
      if (m?.role === "user" && text && !inputSet) {
        inputSet = true;
        db.update(schema.runs).set({ input: text }).where(eq(schema.runs.id, runId)).run();
      }
      if (m?.role === "assistant") {
        if (text) db.update(schema.runs).set({ output: text }).where(eq(schema.runs.id, runId)).run();
        if (m.usage) {
          db.insert(schema.usageEvents)
            .values({
              id: id("use"),
              runId,
              account: accountOf(String(m.provider ?? "?")),
              model: String(m.model ?? "?"),
              inputTokens: m.usage.input ?? 0,
              outputTokens: m.usage.output ?? 0,
              cacheReadTokens: m.usage.cacheRead ?? 0,
              cacheWriteTokens: m.usage.cacheWrite ?? 0,
              costUsd: typeof m.usage.cost?.total === "number" ? m.usage.cost.total : null,
              status: m.stopReason === "error" ? "error" : "ok",
              measuredAt: new Date(),
            })
            .run();
        }
      }
    } else if (event.type === "tool_execution_start") {
      const rowId = id("tc");
      open.set(event.toolCallId, rowId);
      db.insert(schema.toolCalls)
        .values({ id: rowId, runId, toolName: event.toolName, argsJson: json(event.args), status: "running", startedAt: new Date() })
        .onConflictDoNothing()
        .run();
    } else if (event.type === "tool_execution_end") {
      db.update(schema.toolCalls)
        .set({ status: event.isError ? "error" : "ok", resultJson: json(event.result), durationMs: event.durationMs ?? null })
        .where(eq(schema.toolCalls.id, open.get(event.toolCallId) ?? ""))
        .run();
      open.delete(event.toolCallId);
    }
  });
}
