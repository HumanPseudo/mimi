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
  emit({ type: "message_end", message: { role: "assistant", provider: "anthropic", model: "m", content: [{ type: "text", text: "listo" }], usage: { input: 10, output: 2, cost: { total: 0.01 } } } });
  emit({ type: "message_end", message: { role: "user", content: "segunda" } });
  stop();

  const run = db.select().from(tables.runs).all()[0];
  expect([run.input, run.output]).toEqual(["hola", "listo"]);
  expect(db.select().from(tables.messages).all().map((m) => m.seq)).toEqual([1, 2, 3]);
  expect(db.select().from(tables.toolCalls).all()[0]).toMatchObject({ toolName: "bash", status: "ok", durationMs: 3 });
  expect(db.select().from(tables.usageEvents).all()[0]).toMatchObject({ account: "claude", inputTokens: 10, costUsd: 0.01 });

  startRun(db, { workspaceId: wid, source: "cli", localOnly: false, input: "" });
  expect(lastRunWasLocalOnly(db, wid)).toBe(false);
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
