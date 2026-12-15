import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastRunWasLocalOnly, openHistory, recordSession, registerWorkspace, startRun, tables } from "./history";
import { resolveTrust } from "./session";

test("history: workspace once, runs, messages per turn, tools and usage by account", () => {
  const db = openHistory(":memory:");
  const ws = { path: "/tmp/x", name: "x", config: {} };
  const wid = registerWorkspace(db, ws);
  expect(registerWorkspace(db, ws)).toBe(wid);

  const local = startRun(db, { workspaceId: wid, source: "cli", localOnly: true, input: "" });
  expect(lastRunWasLocalOnly(db, wid)).toBe(true);

  let emit: (e: any) => void = () => {};
  const stop = recordSession(db, local, { subscribe: (l) => ((emit = l), () => {}) }, (p) => (p === "anthropic" ? "claude" : p));
  emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "hola" }] } });
  emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
  emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [] }, isError: false, durationMs: 3 });
  // Same provider id again (servers that repeat it): a second row, not a lost call.
  emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: { path: "a" } });
  emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "read", result: { content: [] }, isError: true, durationMs: 1 });
  emit({ type: "message_end", message: { role: "assistant", provider: "anthropic", model: "m", content: [{ type: "text", text: "listo" }], usage: { input: 10, output: 2, cost: { total: 0.01 } } } });
  emit({ type: "message_end", message: { role: "user", content: "segunda" } });
  stop();

  const run = db.select().from(tables.runs).all()[0];
  expect([run.input, run.output]).toEqual(["hola", "listo"]);
  expect(db.select().from(tables.messages).all().map((m) => m.seq)).toEqual([1, 2, 3]);
  const calls = db.select().from(tables.toolCalls).all();
  expect(calls.map((c) => [c.toolName, c.status])).toEqual([["bash", "ok"], ["read", "error"]]);
  expect(calls[0]).toMatchObject({ durationMs: 3 });
  expect(db.select().from(tables.usageEvents).all()[0]).toMatchObject({ account: "claude", inputTokens: 10, costUsd: 0.01 });

  startRun(db, { workspaceId: wid, source: "cli", localOnly: false, input: "" });
  expect(lastRunWasLocalOnly(db, wid)).toBe(false);
});

test("localOnly downgrade: only a workspace or agent setting that went away counts", () => {
  const db = openHistory(":memory:");
  const wid = registerWorkspace(db, { path: "/tmp/lo", name: "lo", config: {} });
  const run = (agent: string, localOnly: boolean, from: string[] | null, parentRunId: string | null = null) =>
    startRun(db, { workspaceId: wid, source: "cli", agent, localOnly, input: "", parentRunId, metaJson: JSON.stringify(from ? { localOnlyFrom: from } : {}) });

  // The executor is local-only by its own file: another agent opens freely after it.
  const exec = run("executor", true, ["agent"]);
  expect(lastRunWasLocalOnly(db, wid, "dev")).toBe(false);
  // The executor without localOnly in its file: its file lost it.
  expect(lastRunWasLocalOnly(db, wid, "executor")).toBe(true);
  // A chain step or a child run does not set anything that can disappear.
  run("planner", true, ["chain"]);
  run("reviewer", true, ["inherited"], exec);
  expect(lastRunWasLocalOnly(db, wid, "planner")).toBe(false);
  expect(lastRunWasLocalOnly(db, wid, "reviewer")).toBe(false);
  // The workspace was local-only: every agent must confirm.
  run("dev", true, ["workspace"]);
  expect(lastRunWasLocalOnly(db, wid, "writer")).toBe(true);
});

test("trust: no project resources → untrusted, nothing asked; asked once, then saved", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "mimi-agent-"));
  const ws = mkdtempSync(join(tmpdir(), "mimi-trust-"));
  let asked = 0;
  const ask = async () => (asked++, true);
  expect(await resolveTrust(ws, agentDir, ask)).toBe(false);
  mkdirSync(join(ws, ".pi"));
  writeFileSync(join(ws, ".pi", "mcp.json"), JSON.stringify({ mcpServers: {} }));
  expect(await resolveTrust(ws, agentDir)).toBe(false); // nobody to ask: untrusted, not saved
  expect(await resolveTrust(ws, agentDir, ask)).toBe(true);
  expect(await resolveTrust(ws, agentDir, ask)).toBe(true);
  expect(asked).toBe(1);
});
