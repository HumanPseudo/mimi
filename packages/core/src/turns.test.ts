import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Before Pi loads: it reads its agent dir once, at import.
const home = mkdtempSync(join(tmpdir(), "mimi-turns-home-"));
process.env.MIMI_HOME = home;
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "mimi-turns-pi-"));

// A model that never stops exploring: it calls `ls` while it has tools, and answers once it has none.
let calls = 0;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "m" }] });
    const body = (await req.json()) as { tools?: unknown[] };
    calls++;
    const chunk = (o: object) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", ...o })}\n\n`;
    const usage = { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 };
    const events = body.tools?.length
      ? [
          chunk({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `t${calls}`, type: "function", function: { name: "ls", arguments: "{}" } }] }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }),
        ]
      : [
          chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }),
        ];
    return new Response(events.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  },
});
afterAll(() => server.stop(true));

writeFileSync(join(home, "accounts.json"), JSON.stringify({ local: { provider: "local", auth: "none", baseUrl: `http://127.0.0.1:${server.port}/v1`, models: ["m"] } }));
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(join(home, "agents", "reviewer.md"), "---\nmodel: local/m\ntools: [ls]\n---\nRevisa.");

const { askAgent } = await import("./index");

describe("maxTurns", () => {
  test("at the limit the agent loses its tools and answers", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-turns-ws-"));
    const answer = await askAgent({ cwd: ws, source: "api", agent: "reviewer", task: "revisa", maxTurns: 3 });
    expect(answer.status).toBe("done");
    expect(answer.output).toBe("OK");
    expect(calls).toBe(4); // 3 turns with tools, then the answer
  }, 30_000);
});
