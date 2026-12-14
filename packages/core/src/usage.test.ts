import { describe, expect, test } from "bun:test";
import { openHistory, registerWorkspace, startRun, tables } from "./history";
import { accountOverLimit, getBudget, monthOf, setBudget, spendByAccount, spendByWorkspace, workspaceOverBudget } from "./usage";
import { awaitApproval, decideApproval, listApprovals } from "./approvals";
import { approvals } from "./middleware";

function seed() {
  const db = openHistory(":memory:");
  const ws = registerWorkspace(db, { path: "/tmp/tesis", name: "tesis", config: {} });
  const other = registerWorkspace(db, { path: "/tmp/lab", name: "lab", config: {} });
  const run = (w: string) => startRun(db, { workspaceId: w, source: "cli", input: "" });
  const use = (runId: string, account: string, cost: number, tokens: number, at = new Date()) =>
    db.insert(tables.usageEvents).values({ id: crypto.randomUUID(), runId, account, model: "m", inputTokens: tokens, outputTokens: 0, costUsd: cost, status: "ok", measuredAt: at }).run();
  const r1 = run(ws);
  const r2 = run(other);
  use(r1, "nvidia", 0.5, 1000);
  use(r1, "claude", 2, 300);
  use(r2, "claude", 1, 200);
  use(r2, "claude", 50, 99999, new Date(2000, 0, 15)); // another month
  return { db, ws, other };
}

describe("usage", () => {
  test("month boundaries", () => {
    const m = monthOf("2026-12");
    expect(m.from).toEqual(new Date(2026, 11, 1));
    expect(m.to).toEqual(new Date(2027, 0, 1));
  });

  test("spend by account and by workspace, this month only", () => {
    const { db, ws, other } = seed();
    expect(spendByAccount(db)).toEqual({ nvidia: { costUsd: 0.5, tokens: 1000, requests: 1, errors: 0 }, claude: { costUsd: 3, tokens: 500, requests: 2, errors: 0 } });
    expect(spendByWorkspace(db)[ws].costUsd).toBe(2.5);
    expect(spendByWorkspace(db)[other].tokens).toBe(200);
    expect(spendByAccount(db, monthOf("2000-01")).claude.costUsd).toBe(50);
  });

  test("account limits in dollars or tokens", () => {
    const { db } = seed();
    expect(accountOverLimit(db, "claude", { provider: "anthropic", auth: "pi-login" })).toBeNull();
    expect(accountOverLimit(db, "claude", { provider: "anthropic", auth: "pi-login", limits: { monthlyUsd: 5 } })).toBeNull();
    expect(accountOverLimit(db, "claude", { provider: "anthropic", auth: "pi-login", limits: { monthlyUsd: 3 } })).toContain("$3.00 de $3.00");
    expect(accountOverLimit(db, "nvidia", { provider: "nvidia", auth: "none", limits: { monthlyTokens: 1000 } })).toContain("1000 de 1000 tokens");
  });

  test("workspace budgets", () => {
    const { db, ws } = seed();
    expect(workspaceOverBudget(db, ws)).toBeNull();
    setBudget(db, ws, { monthlyUsd: 2, monthlyTokens: null });
    expect(getBudget(db, ws)).toEqual({ monthlyUsd: 2, monthlyTokens: null });
    expect(workspaceOverBudget(db, ws)).toContain("agotado");
    setBudget(db, ws, { monthlyUsd: 10, monthlyTokens: null });
    expect(workspaceOverBudget(db, ws)).toBeNull();
    setBudget(db, ws, null);
    expect(getBudget(db, ws)).toBeNull();
    expect(() => setBudget(db, ws, { monthlyUsd: -1, monthlyTokens: null })).toThrow("budget_invalid");
  });
});

describe("approvals outside a terminal", () => {
  const request = (signal?: AbortSignal, timeoutMs = 5000) => ({ toolName: "mcp__reaper__cut_band", input: { track: 1 }, reason: "destructiva", timeoutMs, signal });

  test("a decision resolves the waiting call and is recorded", async () => {
    const db = openHistory(":memory:");
    let id = "";
    const waiting = awaitApproval(db, null, request(), (row) => (id = row.id));
    expect(listApprovals(db, { status: "pending" })).toHaveLength(1);
    expect(decideApproval(id, true)).toBe(true);
    expect(await waiting).toBe(true);
    expect(decideApproval(id, false)).toBe(false); // already decided
    expect(listApprovals(db)[0]).toMatchObject({ status: "approved", toolName: "mcp__reaper__cut_band" });
  });

  test("timeout and abort deny", async () => {
    const db = openHistory(":memory:");
    expect(await awaitApproval(db, null, request(undefined, 20))).toBe(false);
    const controller = new AbortController();
    const waiting = awaitApproval(db, null, request(controller.signal));
    controller.abort();
    expect(await waiting).toBe(false);
    expect(listApprovals(db).map((r) => r.status)).toEqual(["expired", "expired"]);
  });

  test("the approvals middleware waits for the approver when there is no UI", async () => {
    const handlers: Record<string, Function> = {};
    const pi: any = { on: (e: string, h: Function) => (handlers[e] = h), getAllTools: () => [] };
    let asked = "";
    approvals.create(approvals.config.parse({ tools: ["bash"] }), { approve: async (r) => ((asked = r.toolName), false) })(pi);
    expect(await handlers.tool_call({ toolName: "bash", input: {} }, { hasUI: false })).toMatchObject({ block: true, reason: "El usuario no lo aprobó." });
    expect(asked).toBe("bash");
  });
});
