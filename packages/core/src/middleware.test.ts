import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvals, redact, resolveMiddlewares, trimResults, trimText } from "./middleware";
import { addSecretValue, redactDeep, redactText } from "./redact";
import { approveProposal, listProposals, listSkills, runSkill, writeProposal } from "./skills";
import { openHistory, tables } from "./history";

/** A stand-in for Pi's ExtensionAPI: collects handlers, reports tool annotations. */
function fakePi(tools: Array<{ name: string; annotations?: object }> = []) {
  const handlers: Record<string, Function> = {};
  const pi: any = { on: (e: string, h: Function) => (handlers[e] = h), getAllTools: () => tools };
  return { pi, handlers };
}

describe("approvals", () => {
  const tools = [{ name: "mcp__reaper__delete_track", annotations: { destructiveHint: true } }, { name: "mcp__reaper__get_status", annotations: { readOnlyHint: true } }];
  const setup = (config = {}) => {
    const { pi, handlers } = fakePi(tools);
    approvals.create(approvals.config.parse(config))(pi);
    return handlers.tool_call;
  };

  test("destructive MCP tool without UI is blocked; read-only passes", async () => {
    const call = setup();
    expect(await call({ toolName: "mcp__reaper__delete_track", input: {} }, { hasUI: false })).toMatchObject({ block: true });
    expect(await call({ toolName: "mcp__reaper__get_status", input: {} }, { hasUI: false })).toBeUndefined();
    expect(await call({ toolName: "bash", input: {} }, { hasUI: false })).toBeUndefined();
  });

  test("listed patterns ask in the TUI; a no blocks", async () => {
    const call = setup({ tools: ["bash", "mcp__*__render*"] });
    let asked = "";
    const ui = (answer: boolean) => ({ hasUI: true, ui: { confirm: async (t: string) => ((asked = t), answer) } });
    expect(await call({ toolName: "bash", input: { command: "rm x" } }, ui(true))).toBeUndefined();
    expect(asked).toBe("¿Permitir bash?");
    expect(await call({ toolName: "mcp__reaper__render_mix", input: {} }, ui(false))).toMatchObject({ block: true });
  });
});

describe("trim-results", () => {
  test("keeps head and tail of huge results, leaves small ones", () => {
    const { pi, handlers } = fakePi();
    trimResults.create({ maxChars: 1000 })(pi);
    expect(handlers.tool_result({ content: [{ type: "text", text: "corto" }] })).toBeUndefined();
    const big = "A".repeat(3000) + "FIN";
    const out = handlers.tool_result({ content: [{ type: "text", text: big }] }).content[0].text;
    expect(out.length).toBeLessThan(1100);
    expect(out).toContain("recortados por mimi");
    expect(out.endsWith("FIN")).toBe(true);
    expect(trimText("abc", 10)).toBe("abc");
  });
});

describe("redact", () => {
  test("masks known values in text, nested objects and JSON-escaped strings", () => {
    addSecretValue("nvapi-SECRETO-123");
    addSecretValue("local"); // too short: never masked
    expect(redactText("key=nvapi-SECRETO-123 local")).toBe("key=[secreto] local");
    const msg = { role: "toolResult", content: [{ type: "text", text: 'env: "nvapi-SECRETO-123"' }] };
    expect(redactDeep(msg).content[0].text).toBe('env: "[secreto]"');
    const clean = { a: 1 };
    expect(redactDeep(clean)).toBe(clean);

    const { pi, handlers } = fakePi();
    redact.create({})(pi);
    expect(handlers.tool_result({ content: [{ type: "text", text: "nvapi-SECRETO-123" }] }).content[0].text).toBe("[secreto]");
    expect(handlers.message_end({ message: { role: "assistant", content: "ok" } })).toBeUndefined();
  });
});

describe("resolveMiddlewares", () => {
  test("listed in order, redact last; unknown or invalid config fails; user middleware loads", async () => {
    const home = mkdtempSync(join(tmpdir(), "mimi-mw-"));
    process.env.MIMI_HOME = home;
    expect(await resolveMiddlewares([])).toHaveLength(1); // redact only
    expect(await resolveMiddlewares(["approvals", { name: "trim-results", maxChars: 5000 }, "redact"])).toHaveLength(3);
    await expect(resolveMiddlewares(["nope"])).rejects.toThrow("middleware_not_found:nope");
    await expect(resolveMiddlewares([{ name: "trim-results", maxChars: "x" }])).rejects.toThrow("middleware_config_invalid:trim-results");

    mkdirSync(join(home, "middlewares"));
    writeFileSync(
      join(home, "middlewares", "tag.ts"),
      `export default ({ z }) => ({ name: "tag", config: z.object({ label: z.string() }), create: (c) => (pi) => pi.on("tool_result", () => ({ content: [{ type: "text", text: c.label }] })) });\n`,
    );
    const [tag] = await resolveMiddlewares([{ name: "tag", label: "hola" }]);
    const { pi, handlers } = fakePi();
    tag(pi);
    expect(handlers.tool_result({}).content[0].text).toBe("hola");
  });
});

describe("skills", () => {
  test("a proposal stays out of .pi/skills until approved; paths cannot escape", () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-skill-"));
    expect(() => writeProposal(ws, { name: "x", description: "d", instructions: "i", files: [{ path: "../../evil.sh", content: "" }] })).toThrow("proposal_path_invalid");
    writeProposal(ws, { name: "normalize", description: "Normaliza audio", instructions: "Ejecuta el script.", run: "scripts/run.sh", files: [{ path: "scripts/run.sh", content: "#!/bin/sh\necho ok\n" }] });
    expect(listSkills(ws)).toEqual([]);
    expect(listProposals(ws).map((s) => s.name)).toEqual(["normalize"]);
    approveProposal(ws, "normalize");
    expect(listSkills(ws)).toMatchObject([{ name: "normalize", run: "scripts/run.sh" }]);
    expect(existsSync(join(ws, ".mimi", "proposals", "normalize"))).toBe(false);
  });

  test("mimi run executes the script in the workspace, records the run and redacts output", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-run-"));
    const dir = join(ws, ".pi", "skills", "count");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: count\ndescription: Cuenta archivos\nmetadata:\n  run: scripts/count.sh\n---\nCuenta.");
    writeFileSync(join(dir, "scripts", "count.sh"), '#!/bin/sh\necho "args:$*"; pwd; echo nvapi-SECRETO-123; exit 3\n');
    chmodSync(join(dir, "scripts", "count.sh"), 0o755);
    const db = openHistory(":memory:");
    let streamed = "";
    const { runId, exitCode } = await runSkill({ db, workspace: { path: ws, name: "w", config: {} }, name: "count", args: ["a", "b c"], onOutput: (t) => (streamed += t) });
    expect(exitCode).toBe(3);
    expect(streamed).toContain("args:a b c");
    const run = db.select().from(tables.runs).all()[0];
    expect(run).toMatchObject({ id: runId, status: "failed", title: "skill:count", input: "a b c" });
    expect(run.output).toContain(ws);
    expect(run.output).toContain("[secreto]");
    await expect(runSkill({ db, workspace: { path: ws, name: "w", config: {} }, name: "nada", args: [] })).rejects.toThrow("skill_not_found");
  });

  test("cancelling stops the script and what it started", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-cancel-"));
    const dir = join(ws, ".pi", "skills", "slow");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: slow\ndescription: Tarda\nmetadata:\n  run: run.sh\n---\n");
    writeFileSync(join(dir, "run.sh"), "#!/bin/sh\necho empieza\nsleep 30\necho nunca\n");
    chmodSync(join(dir, "run.sh"), 0o755);
    const db = openHistory(":memory:");
    const controller = new AbortController();
    const started = Date.now();
    const result = runSkill({ db, workspace: { path: ws, name: "w", config: {} }, name: "slow", args: [], source: "api", signal: controller.signal, onOutput: () => controller.abort() });
    const { runId } = await result;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(db.select().from(tables.runs).all()[0]).toMatchObject({ id: runId, status: "cancelled", source: "api" });
  });
});
