import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Before Pi loads: it reads its agent dir once, at import.
const home = mkdtempSync(join(tmpdir(), "mimi-stall-home-"));
process.env.MIMI_HOME = home;
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "mimi-stall-pi-"));

// /slow never answers a completion (like a stuck cloud model); /fast answers "ok".
const hits = { slow: 0, fast: 0 };
const server = Bun.serve({
  hostname: "0.0.0.0",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "m" }] });
    await req.json();
    if (url.pathname.startsWith("/slow")) {
      hits.slow++;
      // Hangs until the client gives up, so the server can stop afterwards.
      return new Promise<Response>((resolve) => req.signal.addEventListener("abort", () => resolve(new Response(null, { status: 499 }))));
    }
    hits.fast++;
    const chunk = (o: object) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", ...o })}\n\n`;
    return new Response(
      chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] }) +
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});
afterAll(() => server.stop(true));

// 127.0.0.2 is loopback but not a "local" host for mimi: it stands for a cloud endpoint.
writeFileSync(
  join(home, "accounts.json"),
  JSON.stringify({
    cloud: { provider: "cloud", auth: "none", baseUrl: `http://127.0.0.2:${server.port}/slow/v1`, models: ["m"] },
    local: { provider: "local", auth: "none", baseUrl: `http://127.0.0.1:${server.port}/fast/v1`, models: ["m"] },
  }),
);
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(join(home, "agents", "default.md"), "---\nmodel: cloud/m\nfallback: [local/m]\n---\nResponde breve.");

const { openSession, stallTimeoutMs, getHistory, tables } = await import("./index");
const { eq } = await import("drizzle-orm");

describe("a model that does not answer", () => {
  test("times out and the chain moves to the next model", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-stall-ws-"));
    mkdirSync(join(ws, ".mimi"));
    writeFileSync(join(ws, ".mimi", "config.json"), JSON.stringify({ modelTimeoutSec: 1 }));
    const s = await openSession({ cwd: ws, source: "api" });
    const runId = s.runId();
    const t0 = Date.now();
    await s.runtime.session.prompt("hola");
    expect(Date.now() - t0).toBeLessThan(15_000);
    await s.close("done");
    expect(hits.slow).toBe(1); // no SDK retries on the stuck model
    expect(hits.fast).toBeGreaterThan(0);
    const row = getHistory().select().from(tables.runs).where(eq(tables.runs.id, runId)).get()!;
    expect(row.account).toBe("local");
    expect(row.routingReason).toContain("cloud: no respondió a tiempo");
  }, 30_000);

  test("only chains with a cloud model get it; 0 keeps Pi's default", () => {
    const accounts = {
      cloud: { provider: "nvidia", auth: "env:K", baseUrl: "https://integrate.api.nvidia.com/v1" },
      ollama: { provider: "ollama", auth: "none", baseUrl: "http://127.0.0.1:11434/v1" },
    } as const;
    expect(stallTimeoutMs(["cloud/m", "ollama/x"], accounts)).toBe(120_000);
    expect(stallTimeoutMs(["ollama/x"], accounts)).toBeNull();
    expect(stallTimeoutMs(["cloud/m"], accounts, 30)).toBe(30_000);
    expect(stallTimeoutMs(["cloud/m"], accounts, 0)).toBeNull();
  });
});
