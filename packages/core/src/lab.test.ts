import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LabConfigSchema, type LabConfig } from "@harness/shared";
import { parseChain, runChainWith, type StepRunner } from "./chains";
import type { AgentAnswer } from "./delegate";
import { LabError, labChainText, labProblems, labSetup } from "./lab";
import { loadWorkspace } from "./workspace";

process.env.MIMI_HOME ??= mkdtempSync(join(tmpdir(), "mimi-lab-home-"));

const lab = (o: Partial<LabConfig> = {}): LabConfig => LabConfigSchema.parse({ targetScope: "192.168.56.0/24 (lab propio)", allowHosts: ["192.168.56.10"], ...o });

function folder(files: Record<string, string>) {
  const ws = mkdtempSync(join(tmpdir(), "mimi-lab-ws-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(ws, rel, ".."), { recursive: true });
    writeFileSync(join(ws, rel), body);
  }
  return ws;
}

describe("lab config", () => {
  test("hosts must be named in the scope and narrow; defaults fill the rest", () => {
    expect(labProblems(lab())).toEqual([]);
    expect(labProblems(lab({ allowHosts: ["192.168.56.*"] }))).toEqual([]);
    expect(labProblems(lab({ allowHosts: ["10.0.0.5"] }))[0]).toContain("10.0.0.5 no está en el alcance");
    expect(labProblems(lab({ allowHosts: ["*"] }))[0]).toContain("todo Internet");
    expect(labProblems(lab({ targetScope: "10.0.0.0/8", allowHosts: ["10.*"] }))[0]).toContain("demasiado amplio");
    expect(lab()).toMatchObject({ image: "mi-lab-tools:latest", evidenceDir: "evidencias", shareFolder: true });
    expect(LabConfigSchema.safeParse({ targetScope: "x", allowHosts: ["x"], evidenceDir: "../fuera" }).success).toBe(false);
    expect(LabConfigSchema.safeParse({ targetScope: "x", allowHosts: ["x"], evidenceDir: "/etc" }).success).toBe(false);
  });

  test("setup: the microVM gets the folder without secrets, personal files, excluded paths, old evidence or links", () => {
    const ws = folder({
      "steps.tsv": "1\tnmap\n",
      "notas/a.md": "# a\n",
      ".env": "KEY=x",
      "keys/lab.pem": "-----",
      "privado/plan.md": "no",
      "evidencias/run_old/scan.txt": "viejo",
      ".mimi/config.json": JSON.stringify({ exclude: ["privado/"], lab: { targetScope: "192.168.56.0/24", allowHosts: ["192.168.56.10"], cpus: 2 } }),
    });
    symlinkSync("/etc/passwd", join(ws, "enlace"));
    const s = labSetup(loadWorkspace(ws));
    expect(s.targetScope).toBe("192.168.56.0/24");
    expect(s.sandbox).toMatchObject({ image: "mi-lab-tools:latest", allowHosts: ["192.168.56.10"], cpus: 2, evidenceDir: "evidencias" });
    expect(s.sandbox.files!.paths.sort()).toEqual(["notas/a.md", "steps.tsv"]);
    expect(s.share).toMatchObject({ files: 2, left: 2 });
  });

  test("setup refuses a workspace without lab or with a host out of scope; shareFolder false copies nothing", () => {
    expect(() => labSetup(loadWorkspace(folder({ "a.md": "" })))).toThrow(LabError);
    const bad = folder({ ".mimi/config.json": JSON.stringify({ lab: { targetScope: "192.168.56.10", allowHosts: ["192.168.56.11"] } }) });
    expect(() => labSetup(loadWorkspace(bad))).toThrow("192.168.56.11 no está en el alcance");
    const none = folder({ "a.md": "", ".mimi/config.json": JSON.stringify({ lab: { targetScope: "192.168.56.10", allowHosts: ["192.168.56.10"], shareFolder: false } }) });
    const off = labSetup(loadWorkspace(none));
    expect(off.share).toBeNull();
    expect(off.sandbox.files).toBeUndefined();
  });
});

describe("lab chain", () => {
  const answer = (agent: string, output: string, extra: Partial<AgentAnswer> = {}): AgentAnswer => ({ status: "done", error: null, output, runId: `run_${agent}`, agent, route: "x/m", localOnly: false, checks: [], ...extra });

  test("the chain file parses: executor in the microVM, reviewer pauses, writer last", () => {
    const chain = parseChain(labChainText("ev"), "lab", "lab.md", "workspace");
    expect(chain.steps.map((s) => [s.agent, Boolean(s.sandbox), Boolean(s.pause), Boolean(s.localOnly)])).toEqual([
      ["executor", true, false, true],
      ["reviewer", false, true, true],
      ["writer", false, false, false],
    ]);
    expect(chain.steps[1].task).toContain("ev/{{previous_run}}/");
  });

  test("only the sandboxed step gets the microVM; the reviewer sees the executor's run; local-only ends after your review", async () => {
    const ws = folder({});
    for (const a of ["executor", "reviewer", "writer"]) {
      mkdirSync(join(ws, ".mimi", "agents"), { recursive: true });
      writeFileSync(join(ws, ".mimi", "agents", `${a}.md`), `---\nmodel: x/m\n---\n${a}\n`);
    }
    const chain = parseChain(labChainText(), "lab", "lab.md", "workspace");
    const calls: Parameters<StepRunner>[0][] = [];
    const run: StepRunner = async (o) => (calls.push(o), answer(o.agent, `de ${o.agent}`, { localOnly: o.agent !== "writer" }));
    const r = await runChainWith({ cwd: ws, chain, input: "escanea 192.168.56.10", run, review: async () => ({ action: "continue" }) });
    expect(r.status).toBe("done");
    expect(calls.map((c) => [c.agent, c.sandbox])).toEqual([["executor", true], ["reviewer", false], ["writer", false]]);
    expect(calls[1].task).toContain("evidencias/run_executor/");
    // The executor's answer was not reviewed: local-only carries on to the reviewer. The reviewer's was.
    expect(calls[1].parent?.released).toBeUndefined();
    expect(calls[2].parent).toMatchObject({ agent: "reviewer", released: true });
  });

  test("without a review the reviewer's answer is not released (pauses skipped)", async () => {
    const ws = folder({});
    mkdirSync(join(ws, ".mimi", "agents"), { recursive: true });
    for (const a of ["executor", "reviewer", "writer"]) writeFileSync(join(ws, ".mimi", "agents", `${a}.md`), `---\nmodel: x/m\n---\n${a}\n`);
    const calls: Parameters<StepRunner>[0][] = [];
    const run: StepRunner = async (o) => (calls.push(o), answer(o.agent, "x", { localOnly: true }));
    await runChainWith({ cwd: ws, chain: parseChain(labChainText(), "lab", "lab.md", "workspace"), input: "x", run, pauses: "skip" });
    expect(calls[2].parent?.released).toBeUndefined();
  });
});
