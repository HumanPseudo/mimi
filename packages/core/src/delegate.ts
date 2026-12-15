import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Agent } from "./agents";
import { errorText, type RunOutcome } from "./outcome";
import { redactText } from "./redact";

/** How deep agents may hand work down: root → child → grandchild → great-grandchild. */
export const MAX_DELEGATION_DEPTH = 3;
/** What of a child's answer goes back into the parent's context. */
export const MAX_ANSWER_CHARS = 20_000;

/** Where a session sits in a delegation: its depth and the agents above it, root first, itself last. */
export type Delegation = { depth: number; ancestry: string[] };

/** A child agent's answer, as the parent (or /init) gets it. */
export type AgentAnswer = RunOutcome & { runId: string; agent: string; route: string; localOnly: boolean; checks: string[] };

/**
 * Why `from` may not hand work to `to`, or null. `listed` is false for mimi's own
 * roles (the /init reviewer), which do not need the agent's `delegates`.
 */
export function delegationProblem(opts: { from: Agent; to: Agent | null; toName: string; at: Delegation; parentLocalOnly: boolean; listed?: boolean }): string | null {
  const { from, to, toName, at } = opts;
  if (opts.listed !== false && !from.delegates?.includes(toName)) {
    return `${from.name} no puede delegar en ${toName}: no está en su lista delegates (${from.delegates?.join(", ") || "vacía"})`;
  }
  if (!to) return `no existe el agente ${toName}`;
  if (at.ancestry.includes(toName)) return `ciclo de delegación: ${[...at.ancestry, toName].join(" → ")}`;
  if (at.depth >= MAX_DELEGATION_DEPTH) return `profundidad máxima de delegación (${MAX_DELEGATION_DEPTH}): ${at.ancestry.join(" → ")}`;
  // D10: what a localOnly agent saw (raw evidence) does not go back up to a cloud model.
  if (to.localOnly && !opts.parentLocalOnly) return `${toName} es localOnly y ${from.name} no: su respuesta no puede volver a un modelo en la nube`;
  return null;
}

/** The text the parent reads: a header with the child run, then its answer (or why it failed). */
export function answerText(a: AgentAnswer): string {
  const head = `[${a.agent} · ${a.route} · run ${a.runId} · ${a.status}]`;
  const checks = a.checks.length ? `\n\nComprobación de mimi (sin modelo) sobre esta respuesta:\n- ${a.checks.join("\n- ")}` : "";
  // Redacted either way: a failed child's last text can hold a secret too, and it goes to the parent's model.
  if (a.status !== "done") return redactText(`${head}\nNo terminó: ${a.error ?? a.status}.${a.output ? `\n\nÚltimo texto:\n${a.output.slice(0, MAX_ANSWER_CHARS)}` : ""}`);
  const body = a.output.length > MAX_ANSWER_CHARS ? `${a.output.slice(0, MAX_ANSWER_CHARS)}\n… (recortado; completo en el run ${a.runId})` : a.output;
  return redactText(`${head}\n${body || "(respuesta vacía)"}${checks}`);
}

/**
 * The `delegate` tool: the agent hands a self-contained task to one of its
 * `delegates`, which runs as a child run with its own routing, and gets its
 * final answer back. `ask` does the run (openSession + one prompt).
 */
export function delegateExtension(opts: { agent: Agent; ask: (to: string, task: string, signal?: AbortSignal) => Promise<AgentAnswer> }): ExtensionFactory {
  const names = opts.agent.delegates ?? [];
  return (pi) => {
    pi.registerTool({
      name: "delegate",
      label: "Delegate",
      description:
        `Hand a self-contained task to another agent (${names.join(", ")}) and get its final answer. ` +
        "The other agent does not see this conversation: include the paths, scope and what you expect back. It runs as a child run, with its own model and tools.",
      parameters: Type.Object({
        agent: Type.Union(names.map((n) => Type.Literal(n)), { description: "Agent to delegate to" }),
        task: Type.String({ description: "The full task, self-contained" }),
      }),
      async execute(_id, params, signal, _onUpdate, ctx) {
        const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], details: {}, ...(isError ? { isError } : {}) });
        if (ctx.hasUI) ctx.ui.notify(`mimi: ${opts.agent.name} delega en ${params.agent}`, "info");
        try {
          const answer = await opts.ask(params.agent, params.task, signal);
          return reply(answerText(answer), answer.status !== "done");
        } catch (error) {
          return reply(`No se pudo delegar en ${params.agent}: ${errorText(error)}`, true);
        }
      },
    });
  };
}
