import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { ChainFrontmatterSchema, NameSchema, type ChainFrontmatter, type ChainStep } from "@harness/shared";
import { loadAgent, type Agent } from "./agents";
import type { AgentAnswer } from "./delegate";
import { ConfigError, mimiHome } from "./files";
import type { ApprovalRequest } from "./middleware";
import type { ApprovalRow } from "./approvals";
import type { SandboxConfig } from "@harness/sandbox";
import { errorText } from "./outcome";

/**
 * A chain: agents one after another, set by hand. Each step's final answer is
 * the next step's input; a step with `next` picks the agent that follows it.
 */
export type Chain = ChainFrontmatter & { name: string; instructions: string; file: string; scope: "global" | "workspace" };

const dirs = (workspacePath: string) => [
  { dir: join(workspacePath, ".mimi", "chains"), scope: "workspace" as const },
  { dir: join(mimiHome(), "chains"), scope: "global" as const },
];

export function parseChain(text: string, name: string, file: string, scope: Chain["scope"]): Chain {
  const { frontmatter, body } = parseFrontmatter(text);
  const parsed = ChainFrontmatterSchema.safeParse(frontmatter);
  if (!parsed.success) {
    throw new ConfigError(file, parsed.error.issues.map((i) => `${i.path.join(".") || "(frontmatter)"}: ${i.message}`).join("; "));
  }
  return { ...parsed.data, name, instructions: body.trim(), file, scope };
}

/** A workspace chain replaces the global chain of the same name, whole. */
export function loadChain(name: string, workspacePath: string): Chain | null {
  NameSchema.parse(name);
  for (const { dir, scope } of dirs(workspacePath)) {
    const file = join(dir, `${name}.md`);
    if (existsSync(file)) return parseChain(readFileSync(file, "utf8"), name, file, scope);
  }
  return null;
}

/** A chain file that does not parse: listed apart so one bad file does not hide the others. */
export type InvalidChain = { name: string; scope: Chain["scope"]; file: string; error: string };

export function listChains(workspacePath: string, onInvalid?: (chain: InvalidChain) => void): Chain[] {
  const byName = new Map<string, Chain>();
  const taken = new Set<string>();
  for (const { dir, scope } of dirs(workspacePath)) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const name = f.slice(0, -3);
      if (!f.endsWith(".md") || taken.has(name) || !NameSchema.safeParse(name).success) continue;
      // A broken workspace chain still hides the global one, as loadChain does.
      taken.add(name);
      try {
        byName.set(name, parseChain(readFileSync(join(dir, f), "utf8"), name, join(dir, f), scope));
      } catch (error) {
        onInvalid?.({ name, scope, file: join(dir, f), error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Every agent a chain can reach (steps and `next` choices) that does not exist, before spending a token. */
export function missingAgents(chain: Chain, workspacePath: string): string[] {
  const names = new Set(chain.steps.flatMap((s) => [s.agent, ...(s.next ?? [])]));
  return [...names].filter((n) => {
    try {
      return !loadAgent(n, workspacePath);
    } catch {
      return true;
    }
  });
}

/** `agent1 → agent2 → (dev | devops)`, for listings and for the steps themselves. */
export const chainShape = (chain: Chain) => chain.steps.map((s) => (s.next ? `${s.agent} → (${s.next.join(" | ")})` : s.agent)).join(" → ");

/** The agent a routing step picked: its last `Siguiente: <agente>` line, if it is one of the options. */
export function pickedNext(output: string, options: string[]): string | null {
  // Markdown aside (**Siguiente:** `dev`), the line is exactly "Siguiente: <agente>".
  const picks = output.split("\n").map((l) => /^siguiente\s*:\s*([a-z0-9-]+)\.?$/i.exec(l.replace(/[*`_]/g, "").trim())?.[1]);
  const name = picks.filter(Boolean).at(-1)?.toLowerCase();
  return name && options.includes(name) ? name : null;
}

type StepContext = { chain: Chain; step: ChainStep; index: number; total: number; input: string; previous: AgentAnswer | null; nextAgent: string | null; options: Agent[] };

/** What one step is asked: where it sits in the chain, the shared instructions, and its task. */
export function stepTask(c: StepContext): string {
  const fill = (t: string) =>
    t
      .replaceAll("{{input}}", c.input)
      .replaceAll("{{previous}}", c.previous?.output ?? "")
      .replaceAll("{{previous_agent}}", c.previous?.agent ?? "")
      .replaceAll("{{previous_run}}", c.previous?.runId ?? "");
  const task = c.step.task
    ? fill(c.step.task)
    : c.previous
      ? `Petición original del usuario:\n${c.input}\n\nResultado del paso anterior (${c.previous.agent}):\n${c.previous.output}`
      : c.input;
  const receiver = c.step.next ? "el agente que elijas" : c.nextAgent ? `el agente ${c.nextAgent}` : "el usuario";
  const head = [
    `Cadena «${c.chain.name}» (${chainShape(c.chain)}), paso ${c.index + 1} de ${c.total}: eres ${c.step.agent}. Tu respuesta final la recibe ${receiver}, que no ve nada más de lo que hiciste: escríbela completa y autocontenida.`,
    c.chain.instructions ? `Instrucciones de la cadena:\n${c.chain.instructions}` : "",
  ].filter(Boolean);
  const choose = c.step.next
    ? `\n\nAl terminar, elige quién sigue según lo que haga falta y escribe en la última línea exactamente \`Siguiente: <agente>\`, con uno de:\n${c.options
        .map((a) => `- ${a.name}: ${a.description ?? "(sin descripción)"}`)
        .join("\n")}`
    : "";
  return `${head.join("\n\n")}\n\n---\n\n${task}${choose}`;
}

export type ChainEvent =
  | { type: "step_start"; index: number; total: number; agent: string }
  | { type: "step_run"; index: number; agent: string; runId: string }
  | { type: "step_end"; index: number; total: number; answer: AgentAnswer }
  | { type: "picked"; from: string; agent: string }
  | { type: "paused"; index: number; agent: string; runId: string }
  | { type: "reviewed"; index: number; agent: string; action: ReviewDecision["action"] };

/** What the user decided at a pause. `edit` replaces the answer the next step gets. */
export type ReviewDecision = { action: "continue" } | { action: "cancel" } | { action: "edit"; output: string } | { action: "redo"; feedback: string };

/** A step waiting for review: its answer and who would get it. */
export type ReviewRequest = { chain: string; index: number; total: number; agent: string; answer: AgentAnswer; nextAgent: string | null; signal?: AbortSignal };

/** How many times one paused step can be redone. */
export const MAX_REDOS = 5;

export type ChainResult = {
  status: "done" | "failed" | "cancelled";
  error: string | null;
  output: string;
  /** The first step's run: the chain is its descendants (GET /runs/:id/chain). */
  rootRunId: string | null;
  steps: AgentAnswer[];
};

/** How one step runs: askAgent, injected so the order and hand-offs can be tested without a model. */
export type StepRunner = (opts: {
  agent: string;
  task: string;
  title: string;
  agentOverride: Partial<Pick<Agent, "model" | "fallback" | "delegates" | "localOnly">>;
  previous: AgentAnswer | null;
  /** The run this one hangs from: the step before, or the attempt it redoes (one tree per chain). */
  parent: (AgentAnswer & { released?: boolean }) | null;
  /** The step's bash runs in the lab microVM. */
  sandbox: boolean;
  onStart?: (runId: string) => void;
}) => Promise<AgentAnswer>;

export type RunChainOptions = {
  cwd: string;
  chain: Chain;
  input: string;
  source: "cli" | "api";
  signal?: AbortSignal;
  passphrase?: () => Promise<string>;
  onApprovalRequest?: (request: ApprovalRow) => void;
  approve?: (request: ApprovalRequest) => Promise<boolean>;
  confirmLocalOnlyOff?: boolean;
  onEvent?: (event: ChainEvent) => void;
  /** Asks the user at a pause. Without it, a chain that pauses stops there. */
  review?: (request: ReviewRequest) => Promise<ReviewDecision>;
  /** ask: the steps with `pause`; all: after every step but the last; skip: never. */
  pauses?: "ask" | "all" | "skip";
  /** Writes fields into a step's run (the review decision). */
  note?: (runId: string, fields: Record<string, unknown>) => void;
  /** The workspace's lab: its scope goes on every step, its microVM to the steps with `sandbox`. */
  lab?: { targetScope: string; sandbox: SandboxConfig };
};

/**
 * Runs the steps in order. Each step is a run whose parent is the step before
 * (so the whole chain is one tree in the history), with its own routing; after
 * a local-only step, every later step is local-only too (D10). Stops at the
 * first step that does not finish.
 */
export async function runChainWith(opts: Omit<RunChainOptions, "cwd" | "source" | "passphrase" | "onApprovalRequest" | "approve" | "confirmLocalOnlyOff"> & { cwd: string; run: StepRunner }): Promise<ChainResult> {
  const { chain } = opts;
  const missing = missingAgents(chain, opts.cwd);
  if (missing.length) return { status: "failed", error: `agentes que no existen: ${missing.join(", ")}`, output: "", rootRunId: null, steps: [] };

  const queue: ChainStep[] = [...chain.steps];
  const steps: AgentAnswer[] = [];
  let previous: (AgentAnswer & { released?: boolean }) | null = null;
  for (let i = 0; i < queue.length; i += 1) {
    if (opts.signal?.aborted) return { status: "cancelled", error: null, output: previous?.output ?? "", rootRunId: steps[0]?.runId ?? null, steps };
    const step = queue[i];
    const options = (step.next ?? []).map((n) => loadAgent(n, opts.cwd)!);
    const total = queue.length + (step.next ? 1 : 0);
    const nextAgent = queue[i + 1]?.agent ?? null;
    opts.onEvent?.({ type: "step_start", index: i, total, agent: step.agent });
    const baseTask = stepTask({ chain, step, index: i, total, input: opts.input, previous, nextAgent, options });
    const agentOverride = { model: step.model, fallback: step.fallback, delegates: step.delegates, localOnly: step.localOnly };
    let task = baseTask;
    let answer: AgentAnswer;
    let redos = 0;
    let released = false;
    let parent = previous;
    // A paused step can be redone with the user's comments; each try is its own run.
    for (;;) {
      try {
        answer = await opts.run({ agent: step.agent, task, title: `cadena ${chain.name} · ${i + 1}/${total} · ${step.agent}${redos ? ` · rehecho ${redos}` : ""}`, agentOverride, previous, parent, sandbox: Boolean(step.sandbox), onStart: (runId) => opts.onEvent?.({ type: "step_run", index: i, agent: step.agent, runId }) });
      } catch (error) {
        // Before the first run there is no chain yet: the caller reports it (local_only_downgrade…).
        // Later, a step that cannot open (no account left) ends the chain it belongs to.
        if (!steps.length) throw error;
        return { status: "failed", error: `paso ${i + 1} (${step.agent}): ${errorText(error)}`, output: previous?.output ?? "", rootRunId: steps[0].runId, steps };
      }
      steps.push(answer);
      opts.onEvent?.({ type: "step_end", index: i, total, answer });
      if (answer.status !== "done") {
        return { status: answer.status, error: `paso ${i + 1} (${step.agent}): ${answer.error ?? answer.status}`, output: answer.output, rootRunId: steps[0].runId, steps };
      }
      const last = i + 1 >= total;
      const pause = opts.pauses === "skip" ? false : opts.pauses === "all" ? !last : Boolean(step.pause) && !last;
      if (!pause) break;
      if (!opts.review) {
        return { status: "failed", error: `paso ${i + 1} (${step.agent}) pide revisión y aquí no hay quién la haga: usa una terminal o la API, o ejecútala sin pausas`, output: answer.output, rootRunId: steps[0].runId, steps };
      }
      opts.onEvent?.({ type: "paused", index: i, agent: step.agent, runId: answer.runId });
      const decision = await opts.review({ chain: chain.name, index: i, total, agent: step.agent, answer, nextAgent: step.next ? `(${step.next.join(" | ")})` : nextAgent, signal: opts.signal });
      opts.note?.(answer.runId, { review: { action: decision.action, at: new Date().toISOString(), ...(decision.action === "redo" ? { feedback: decision.feedback } : {}) } });
      opts.onEvent?.({ type: "reviewed", index: i, agent: step.agent, action: decision.action });
      if (decision.action === "cancel") return { status: "cancelled", error: `cancelada en la revisión del paso ${i + 1} (${step.agent})`, output: answer.output, rootRunId: steps[0].runId, steps };
      // The user read what goes on: from here, the next step need not stay local-only (D10).
      if (decision.action === "edit") {
        answer = { ...answer, output: decision.output };
        steps[steps.length - 1] = answer;
        released = true;
        break;
      }
      if (decision.action === "continue") {
        released = true;
        break;
      }
      if (++redos > MAX_REDOS) return { status: "failed", error: `paso ${i + 1} (${step.agent}): más de ${MAX_REDOS} intentos`, output: answer.output, rootRunId: steps[0].runId, steps };
      parent = answer;
      task = `${baseTask}\n\n---\n\nTu respuesta anterior:\n${answer.output}\n\nEl usuario la revisó y pide estos cambios:\n${decision.feedback}\n\nEntrega la respuesta completa corregida.`;
    }
    if (step.next) {
      const picked = pickedNext(answer.output, step.next);
      if (!picked) {
        return { status: "failed", error: `paso ${i + 1} (${step.agent}) no eligió quién sigue: falta «Siguiente: <agente>» con uno de ${step.next.join(", ")}`, output: answer.output, rootRunId: steps[0].runId, steps };
      }
      opts.onEvent?.({ type: "picked", from: step.agent, agent: picked });
      queue.splice(i + 1, 0, { agent: picked });
    }
    previous = released ? { ...answer, released } : answer;
  }
  return { status: "done", error: null, output: previous?.output ?? "", rootRunId: steps[0]?.runId ?? null, steps };
}
