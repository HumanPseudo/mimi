import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Before Pi loads: it reads its agent dir once, at import.
const home = mkdtempSync(join(tmpdir(), "mimi-resume-home-"));
process.env.MIMI_HOME = home;
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "mimi-resume-pi-"));

// A local OpenAI-compatible model that answers "eco N" and keeps what it was sent.
const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fake" }] });
    const body = await req.json();
    requests.push(body);
    const chunk = (o: object) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "fake", ...o })}\n\n`;
    const text = `eco ${requests.length}`;
    return new Response(
      chunk({ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }) +
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});
afterAll(() => server.stop(true));

writeFileSync(
  join(home, "accounts.json"),
  JSON.stringify({ local: { provider: "local", auth: "none", baseUrl: `http://127.0.0.1:${server.port}/v1`, models: ["fake"] } }),
);
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(join(home, "agents", "default.md"), "---\nmodel: local/fake\n---\nResponde breve.");

const { openSession, savedSession, getHistory, tables } = await import("./index");
const { eq } = await import("drizzle-orm");

const contents = (r: (typeof requests)[number]) => r.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

describe("resume", () => {
  test("a closed run continues from its saved session: same run, the model sees the earlier turns", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-resume-ws-"));
    const first = await openSession({ cwd: ws, source: "api", persistSessions: true });
    const runId = first.runId();
    await first.runtime.session.prompt("me llamo Ana");
    await first.close("done");

    const db = getHistory();
    const row = db.select().from(tables.runs).where(eq(tables.runs.id, runId)).get()!;
    const file = savedSession(row);
    expect(file).toStartWith(join(home, "sessions"));

    const again = await openSession({ cwd: ws, source: "api", resume: { runId, sessionFile: file! } });
    expect(again.runId()).toBe(runId);
    await again.runtime.session.prompt("¿cómo me llamo?");
    await again.close("done");

    const last = requests.at(-1)!;
    expect(contents(last)).toContain("me llamo Ana");
    expect(contents(last)).toContain("eco 1");
    // One run, every message in order, no copy of the first turn.
    const msgs = db.select().from(tables.messages).where(eq(tables.messages.runId, runId)).all().sort((a, b) => a.seq - b.seq);
    // Pi records its system prompt once, when the session starts; resuming does not add another.
    expect(msgs.map((m) => `${m.role}:${m.content}`)).toEqual(["system:null", "user:me llamo Ana", "assistant:eco 1", "user:¿cómo me llamo?", "assistant:eco 2"]);
    expect(db.select().from(tables.runs).where(eq(tables.runs.workspaceId, row.workspaceId)).all()).toHaveLength(1);
    expect(JSON.parse(db.select().from(tables.runs).where(eq(tables.runs.id, runId)).get()!.metaJson ?? "{}").resumedAt).toBeString();
  });

  test("not resumable: still running, a sandbox, no file, or a file outside ~/.mimi/sessions", async () => {
    const meta = (o: object) => JSON.stringify(o);
    expect(savedSession({ status: "running", metaJson: meta({ piSession: join(home, "sessions", "x.jsonl") }) })).toBeNull();
    expect(savedSession({ status: "done", metaJson: meta({ sandbox: { image: "x" }, piSession: "y" }) })).toBeNull();
    expect(savedSession({ status: "done", metaJson: meta({ piSession: join(home, "sessions", "nope.jsonl") }) })).toBeNull();
    const outside = join(mkdtempSync(join(tmpdir(), "mimi-out-")), "s.jsonl");
    writeFileSync(outside, "{}");
    expect(savedSession({ status: "done", metaJson: meta({ piSession: outside }) })).toBeNull();
    expect(savedSession({ status: "done", metaJson: "{roto" })).toBeNull();
    const ws = mkdtempSync(join(tmpdir(), "mimi-resume-ws-"));
    await expect(openSession({ cwd: ws, source: "api", resume: { runId: "run_x", sessionFile: outside } })).rejects.toThrow("session_not_found");
  });
});
