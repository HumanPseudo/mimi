import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentFrontmatterSchema, WorkspaceConfigSchema } from "@harness/shared";
import { agentContract, agentWithModel, loadAgent, roleAgent, type Agent } from "./agents";
import { answerText, delegationProblem, MAX_DELEGATION_DEPTH, type AgentAnswer } from "./delegate";
import { checkOutput, checkToolErrors, runOutcome } from "./outcome";
import { addSecretValue } from "./redact";

process.env.MIMI_HOME = mkdtempSync(join(tmpdir(), "mimi-deleg-home-"));

const agent = (name: string, extra: Partial<Agent> = {}): Agent => ({ name, prompt: "", file: `${name}.md`, scope: "global", ...extra });

function folder(files: Record<string, string>) {
  const ws = mkdtempSync(join(tmpdir(), "mimi-deleg-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(ws, rel, ".."), { recursive: true });
    writeFileSync(join(ws, rel), body);
  }
  return ws;
}

describe("run outcome", () => {
  test("a loop that stopped after a tool, with no answer, failed", () => {
    const o = runOutcome([{ role: "user", content: "x" }, { role: "assistant", content: [], stopReason: "toolUse" }, { role: "toolResult", toolName: "read", content: [] }]);
    expect(o.status).toBe("failed");
    expect(o.error).toContain("herramienta read");
  });

  test("a provider error is a failure even when the TUI exits 0", () => {
    const messages = [
      { role: "user", content: "hola" },
      { role: "assistant", content: [], stopReason: "error", errorMessage: '401: {"message":"Invalid credential"}' },
    ];
    expect(runOutcome(messages)).toEqual({ status: "failed", error: '401: {"message":"Invalid credential"}', output: "" });
  });

  test("aborted is cancelled; a limit stop wins; the last assistant text is the output", () => {
    expect(runOutcome([{ role: "assistant", content: "a medias", stopReason: "aborted" }]).status).toBe("cancelled");
    expect(runOutcome([{ role: "assistant", content: "x", stopReason: "stop" }], { limitStop: "presupuesto agotado" })).toMatchObject({ status: "failed", error: "presupuesto agotado" });
    expect(runOutcome([{ role: "assistant", content: [{ type: "text", text: "listo" }], stopReason: "stop" }])).toEqual({ status: "done", error: null, output: "listo" });
    expect(runOutcome([]).status).toBe("done");
  });
});

describe("tool errors check", () => {
  const user = { role: "user", content: "revisa" };
  const call = (name: string) => ({ role: "assistant", content: [{ type: "toolCall", name }] });
  const result = (toolName: string, text: string, isError: boolean) => ({ role: "toolResult", toolName, isError, content: [{ type: "text", text }] });
  const answer = { role: "assistant", content: "Hecho", stopReason: "stop" };

  test("a tool the agent does not have", () => {
    const issues = checkToolErrors([user, call("bash"), result("bash", "Tool bash not found", true), answer]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("no tiene: bash");
  });

  test("every call failed for another reason", () => {
    const issues = checkToolErrors([user, call("bash"), result("bash", "denegado por el usuario", true), answer]);
    expect(issues[0]).toContain("fallaron todas sus herramientas (1): bash: denegado por el usuario");
  });

  test("no warning when one call worked, there were none, or it was an earlier turn", () => {
    expect(checkToolErrors([user, result("bash", "Tool bash not found", true), result("read", "ok", false), answer])).toEqual([]);
    expect(checkToolErrors([user, answer])).toEqual([]);
    expect(checkToolErrors([user, result("bash", "Tool bash not found", true), answer, user, answer])).toEqual([]);
  });
});

describe("output check", () => {
  const ws = folder({ "src/a.ts": "1\n2\n3\n", "Reporte final.md": "x" });

  test("flags a script the conversation does not use, with the words", () => {
    const issues = checkOutput("Competencias técnicas y概念uales consolidadas, con排除 explícito.", { cwd: ws, prompt: "haz un reporte" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("chino");
    expect(issues[0]).toContain("«y概念uales»");
    // The user wrote in it: not a problem.
    expect(checkOutput("你好", { cwd: ws, prompt: "di 你好" })).toEqual([]);
  });

  test("cited files and line ranges must exist; bare names, globs and code are left alone", () => {
    const issues = checkOutput("Ver `src/a.ts:2`, `src/a.ts:9`, `src/b.ts`, `Reporte final.md`, `otro.ts`, `src/*.ts`, `session.prompt`", { cwd: ws });
    expect(issues).toEqual(["cita src/a.ts:9 pero el archivo tiene 4 líneas", "cita un archivo que no existe: src/b.ts"]);
  });
});

describe("delegation", () => {
  const at = { depth: 0, ancestry: ["dev"] };
  const dev = agent("dev", { delegates: ["reviewer"] });

  test("only to listed agents, unless mimi asks for a role", () => {
    expect(delegationProblem({ from: dev, to: agent("reviewer"), toName: "reviewer", at, parentLocalOnly: false })).toBeNull();
    expect(delegationProblem({ from: dev, to: agent("executor"), toName: "executor", at, parentLocalOnly: false })).toContain("no está en su lista");
    expect(delegationProblem({ from: agent("x"), to: agent("reviewer"), toName: "reviewer", at, parentLocalOnly: false, listed: false })).toBeNull();
    expect(delegationProblem({ from: dev, to: null, toName: "reviewer", at, parentLocalOnly: false })).toContain("no existe");
  });

  test("no cycles and a depth limit", () => {
    const back = agent("reviewer", { delegates: ["dev"] });
    expect(delegationProblem({ from: back, to: dev, toName: "dev", at: { depth: 1, ancestry: ["dev", "reviewer"] }, parentLocalOnly: false })).toContain("ciclo de delegación: dev → reviewer → dev");
    const deep = { depth: MAX_DELEGATION_DEPTH, ancestry: ["a", "b", "c", "dev"] };
    expect(delegationProblem({ from: dev, to: agent("reviewer"), toName: "reviewer", at: deep, parentLocalOnly: false })).toContain("profundidad máxima");
  });

  test("D10: a localOnly agent does not answer to a cloud agent", () => {
    const local = agent("reviewer", { localOnly: true });
    expect(delegationProblem({ from: dev, to: local, toName: "reviewer", at, parentLocalOnly: false })).toContain("localOnly");
    expect(delegationProblem({ from: dev, to: local, toName: "reviewer", at, parentLocalOnly: true })).toBeNull();
  });

  test("the parent reads a header, the answer and mimi's check; failures say why", () => {
    const a: AgentAnswer = { status: "done", error: null, output: "OK", runId: "run_1", agent: "reviewer", route: "ollama/llama3.1", localOnly: false, checks: ["cita un archivo que no existe: x/y.ts"] };
    expect(answerText(a)).toBe("[reviewer · ollama/llama3.1 · run run_1 · done]\nOK\n\nComprobación de mimi (sin modelo) sobre esta respuesta:\n- cita un archivo que no existe: x/y.ts");
    expect(answerText({ ...a, status: "failed", error: "401", output: "", checks: [] })).toBe("[reviewer · ollama/llama3.1 · run run_1 · failed]\nNo terminó: 401.");
    // A failed child's last text is masked too: it goes to the parent's model all the same.
    addSecretValue("clave-secreta-123");
    expect(answerText({ ...a, status: "failed", error: "límite", output: "usé clave-secreta-123", checks: [] })).toContain("usé [secreto]");
  });
});

describe("agents: roles and contracts", () => {
  test("schema: receives, returns, delegates; roles in the workspace", () => {
    expect(AgentFrontmatterSchema.parse({ returns: "OK o problemas", delegates: ["reviewer"] }).delegates).toEqual(["reviewer"]);
    expect(() => AgentFrontmatterSchema.parse({ delegates: ["Mal Nombre"] })).toThrow();
    expect(WorkspaceConfigSchema.parse({ roles: { "context-reviewer": "code-reviewer" } }).roles).toEqual({ "context-reviewer": "code-reviewer" });
    expect(() => WorkspaceConfigSchema.parse({ roles: { otro: "x" } })).toThrow();
  });

  test("changing the model keeps the contract", () => {
    const text = agentWithModel(`---\nreturns: "lista"\ndelegates: [reviewer]\n---\nPrompt\n`, "ollama/llama3.1", []);
    expect(text).toContain('returns: "lista"');
    expect(text).toContain('delegates: ["reviewer"]');
  });

  test("a role: workspace roles, then the role's name, then legacy names", () => {
    const ws = folder({
      ".mimi/agents/reviewer.md": "---\ndescription: lab\n---\nLab.\n",
      ".mimi/agents/code-reviewer.md": "---\ndescription: código\n---\nCódigo.\n",
    });
    expect(roleAgent("context-reviewer", ws, {}, ["reviewer"])!.name).toBe("reviewer");
    expect(roleAgent("context-reviewer", ws, { "context-reviewer": "code-reviewer" }, ["reviewer"])!.name).toBe("code-reviewer");
    writeFileSync(join(ws, ".mimi/agents/context-reviewer.md"), "---\n---\nRevisor.\n");
    expect(roleAgent("context-reviewer", ws, {}, ["reviewer"])!.name).toBe("context-reviewer");
    expect(roleAgent("context-reviewer", folder({}), {}, ["reviewer"])).toBeNull();
    expect(loadAgent("code-reviewer", ws)!.description).toBe("código");
  });

  test("the contract tells the agent what it gets, what to return and who it can delegate to", () => {
    const c = agentContract(agent("dev", { receives: "una tarea", returns: "archivos y tests", delegates: ["reviewer"] }), [agent("reviewer", { description: "Revisa cambios", returns: "problemas u OK" })]);
    expect(c).toContain("## Input\nuna tarea");
    expect(c).toContain("contains: archivos y tests");
    expect(c).toContain("- reviewer: Revisa cambios. Returns: problemas u OK");
    expect(agentContract(agent("solo"))).toBe("");
  });
});
