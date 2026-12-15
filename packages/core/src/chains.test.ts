import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgent } from "./agents";
import { chainShape, listChains, loadChain, missingAgents, parseChain, pickedNext, runChainWith, stepTask, type Chain, type ReviewDecision, type StepRunner } from "./chains";
import type { AgentAnswer } from "./delegate";
import { applySeed, planSeed, SEED_CHAINS, seedChainText } from "./seed";

const home = mkdtempSync(join(tmpdir(), "mimi-chain-home-"));
process.env.MIMI_HOME = home;
const ws = mkdtempSync(join(tmpdir(), "mimi-chain-ws-"));

// A default agent with a cloud model, a local account: what the seed picks models from.
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(join(home, "agents", "default.md"), `---\nmodel: claude/claude-opus-4-7\n---\nDefault.\n`);
writeFileSync(join(home, "accounts.json"), JSON.stringify({ ollama: { provider: "ollama", auth: "none", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3.1"] } }));

describe("seed", () => {
  test("creates the agents and chains with models by role; existing ones are kept", async () => {
    writeFileSync(join(home, "agents", "planner.md"), `---\nmodel: nvidia/minimax\nfallback: [ollama/llama3.1]\ntools: [bash]\n---\nViejo.\n`);
    const plan = planSeed();
    expect(plan.find((f) => f.name === "planner")!.action).toBe("keep");
    expect(plan.filter((f) => f.action === "create").map((f) => f.name)).toEqual(["preparer", "executor", "reviewer", "dev", "devops", "writer", "ciber", "dev", "auto"]);
    await applySeed(plan);
    expect(loadAgent("preparer", ws)!.model).toBe("claude/claude-opus-4-7");
    expect(loadAgent("executor", ws)).toMatchObject({ model: "ollama/llama3.1", localOnly: true });
    expect(loadAgent("reviewer", ws)!.model).toBe("ollama/llama3.1");
    expect(loadAgent("planner", ws)!.prompt).toBe("Viejo.");
  });

  test("--update rewrites prompt, tools and contract, keeps the model chain, and versions the old file", async () => {
    const plan = planSeed({ update: true });
    expect(plan.find((f) => f.name === "planner")!.action).toBe("update");
    expect(plan.find((f) => f.name === "preparer")!.action).toBe("same");
    await applySeed(plan);
    const planner = loadAgent("planner", ws)!;
    expect(planner).toMatchObject({ model: "nvidia/minimax", fallback: ["ollama/llama3.1"], tools: ["read", "grep", "find", "ls"] });
    expect(planner.returns).toContain("Prompt para el ejecutor");
    expect(planSeed({ update: true }).every((f) => f.action === "same")).toBe(true);
  });

  test("seed chains are valid files that read back as written", () => {
    for (const c of SEED_CHAINS) {
      const parsed = parseChain(seedChainText(c), c.name, "x.md", "global");
      expect(parsed.steps).toEqual(c.fields.steps);
      expect(parsed.instructions).toBe(c.instructions);
    }
    expect(readFileSync(join(home, "chains", "ciber.md"), "utf8")).toContain('  - {agent: "executor",localOnly: true}');
  });
});

describe("chains", () => {
  const answer = (agent: string, output: string, extra: Partial<AgentAnswer> = {}): AgentAnswer => ({ status: "done", error: null, output, runId: `run_${agent}`, agent, route: "x/m", localOnly: false, checks: [], ...extra });

  test("listed with their shape; a workspace chain replaces the global one", () => {
    expect(listChains(ws).map((c) => `${c.name}: ${chainShape(c)}`)).toEqual([
      "auto: planner → (dev | devops | executor | writer)",
      "ciber: planner → preparer → executor",
      "dev: planner → dev → reviewer",
    ]);
    mkdirSync(join(ws, ".mimi", "chains"), { recursive: true });
    writeFileSync(join(ws, ".mimi", "chains", "dev.md"), `---\nsteps:\n  - agent: dev\n  - agent: nadie\n---\n`);
    expect(loadChain("dev", ws)!.scope).toBe("workspace");
    expect(missingAgents(loadChain("dev", ws)!, ws)).toEqual(["nadie"]);

    // One file that does not parse is reported apart; the others are still listed.
    writeFileSync(join(ws, ".mimi", "chains", "rota.md"), `---\nsteps: []\n---\n`);
    const invalid: string[] = [];
    expect(listChains(ws, (c) => invalid.push(`${c.name}:${c.scope}`)).map((c) => c.name)).toEqual(["auto", "ciber", "dev"]);
    expect(invalid).toEqual(["rota:workspace"]);
    rmSync(join(ws, ".mimi", "chains", "rota.md"));
  });

  test("each answer is the next step's input; step overrides go to the agent; it stops at a failure", async () => {
    const calls: Parameters<StepRunner>[0][] = [];
    const run: StepRunner = async (o) => (calls.push(o), answer(o.agent, `salida de ${o.agent}`));
    const ciber = loadChain("ciber", ws)!;
    const r = await runChainWith({ cwd: ws, chain: ciber, input: "audita 10.0.0.5", run, pauses: "skip" });
    expect(r).toMatchObject({ status: "done", output: "salida de executor", rootRunId: "run_planner" });
    expect(calls.map((c) => c.agent)).toEqual(["planner", "preparer", "executor"]);
    expect(calls[0].task).toContain("paso 1 de 3: eres planner. Tu respuesta final la recibe el agente preparer");
    expect(calls[0].task).toContain("laboratorio autorizado");
    expect(calls[0].task.endsWith("audita 10.0.0.5")).toBe(true);
    expect(calls[1].task).toContain("Resultado del paso anterior (planner):\nsalida de planner");
    expect(calls[1].previous!.agent).toBe("planner");
    expect(calls[2].agentOverride.localOnly).toBe(true);
    expect(calls[2].task).toContain("la recibe el usuario");

    const failing: StepRunner = async (o) => answer(o.agent, "", o.agent === "preparer" ? { status: "failed", error: "401" } : {});
    expect(await runChainWith({ cwd: ws, chain: ciber, input: "x", run: failing, pauses: "skip" })).toMatchObject({ status: "failed", error: "paso 2 (preparer): 401" });

    // A later step that cannot even open (no account left) ends the chain; the first one is the caller's to report.
    const noAccount = Object.assign(new Error("no_model_available"), { detail: [{ ref: "claude/opus", why: "sin clave" }] });
    const throwing: StepRunner = async (o) => {
      if (o.agent === "preparer") throw noAccount;
      return answer(o.agent, "plan");
    };
    expect(await runChainWith({ cwd: ws, chain: ciber, input: "x", run: throwing, pauses: "skip" })).toMatchObject({
      status: "failed",
      error: "paso 2 (preparer): no_model_available (claude/opus: sin clave)",
      rootRunId: "run_planner",
    });
    const first: StepRunner = async () => {
      throw noAccount;
    };
    await expect(runChainWith({ cwd: ws, chain: ciber, input: "x", run: first, pauses: "skip" })).rejects.toThrow("no_model_available");
  });

  test("a step with `next` picks who follows; a wrong pick stops the chain", async () => {
    const auto = loadChain("auto", ws)!;
    const seen: string[] = [];
    const run: StepRunner = async (o) => {
      seen.push(o.agent);
      return answer(o.agent, o.agent === "planner" ? "## Plan\n1. desplegar\n\nSiguiente: devops" : "desplegado");
    };
    const events: string[] = [];
    const r = await runChainWith({ cwd: ws, chain: auto, input: "despliega", run, pauses: "skip", onEvent: (e) => e.type === "picked" && events.push(e.agent) });
    expect(seen).toEqual(["planner", "devops"]);
    expect(events).toEqual(["devops"]);
    expect(r.output).toBe("desplegado");

    const bad: StepRunner = async (o) => answer(o.agent, "Siguiente: hacker");
    expect((await runChainWith({ cwd: ws, chain: auto, input: "x", run: bad, pauses: "skip" })).error).toContain("no eligió quién sigue");
  });

  test("pause: continue, edit (the next step gets your version), redo with comments, cancel", async () => {
    const chain: Chain = { name: "p", steps: [{ agent: "planner", pause: true }, { agent: "dev", pause: true }], instructions: "", file: "p.md", scope: "global" };
    const calls: Parameters<StepRunner>[0][] = [];
    let n = 0;
    const run: StepRunner = async (o) => (calls.push(o), answer(o.agent, `${o.agent} v${++n}`, { runId: `run_${n}` }));
    const notes: Array<[string, any]> = [];
    const decisions: ReviewDecision[] = [{ action: "redo", feedback: "más corto" }, { action: "edit", output: "plan editado" }];
    const asked: string[] = [];
    const r = await runChainWith({
      cwd: ws,
      chain,
      input: "x",
      run,
      review: async (q) => (asked.push(`${q.agent}→${q.nextAgent}`), decisions.shift()!),
      note: (id, f) => notes.push([id, (f.review as { action: string }).action]),
    });
    // planner ran twice (redo), then its edited answer went to dev; dev is last, so no pause.
    expect(calls.map((c) => c.agent)).toEqual(["planner", "planner", "dev"]);
    expect(calls[1].task).toContain("Tu respuesta anterior:\nplanner v1\n\nEl usuario la revisó y pide estos cambios:\nmás corto");
    expect(calls[2].task).toContain("Resultado del paso anterior (planner):\nplan editado");
    // One tree: the redo hangs from the first attempt, dev from the attempt that was kept.
    expect(calls.map((c) => c.parent?.runId ?? null)).toEqual([null, "run_1", "run_2"]);
    expect(asked).toEqual(["planner→dev", "planner→dev"]);
    expect(notes).toEqual([["run_1", "redo"], ["run_2", "edit"]]);
    expect(r).toMatchObject({ status: "done", output: "dev v3" });

    const cancelled = await runChainWith({ cwd: ws, chain, input: "x", run, review: async () => ({ action: "cancel" }) });
    expect(cancelled).toMatchObject({ status: "cancelled", error: "cancelada en la revisión del paso 1 (planner)" });
  });

  test("pause modes: without a reviewer it stops; skip ignores pauses; all pauses after every step but the last", async () => {
    const run: StepRunner = async (o) => answer(o.agent, o.agent);
    const ciber = loadChain("ciber", ws)!;
    expect((await runChainWith({ cwd: ws, chain: ciber, input: "x", run })).error).toContain("pide revisión");
    expect((await runChainWith({ cwd: ws, chain: ciber, input: "x", run, pauses: "skip" })).status).toBe("done");
    const plain: Chain = { name: "q", steps: [{ agent: "planner" }, { agent: "dev" }, { agent: "reviewer" }], instructions: "", file: "q.md", scope: "global" };
    const at: string[] = [];
    await runChainWith({ cwd: ws, chain: plain, input: "x", run, pauses: "all", review: async (q) => (at.push(q.agent), { action: "continue" }) });
    expect(at).toEqual(["planner", "dev"]);
  });

  test("the pick is the last `Siguiente:` line, in the usual markdown forms", () => {
    expect(pickedNext("Siguiente: dev", ["dev"])).toBe("dev");
    expect(pickedNext("**Siguiente:** `devops`", ["dev", "devops"])).toBe("devops");
    expect(pickedNext("siguiente: dev\n...\nSiguiente: writer", ["dev", "writer"])).toBe("writer");
    expect(pickedNext("El siguiente: dev", ["dev"])).toBeNull();
  });

  test("a step's own task template", () => {
    const chain: Chain = { name: "t", steps: [{ agent: "a" }, { agent: "b", task: "Revisa lo de {{previous_agent}}: {{previous}} (pedido: {{input}})" }], instructions: "", file: "t.md", scope: "global" };
    const t = stepTask({ chain, step: chain.steps[1], index: 1, total: 2, input: "X", previous: answer("a", "Y"), nextAgent: null, options: [] });
    expect(t.endsWith("Revisa lo de a: Y (pedido: X)")).toBe(true);
  });
});
