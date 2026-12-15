import { Hono } from "hono";
import { chainShape, errorText, findWorkspace, getHistory, listChains, loadChain, missingAgents, runChain, type ChainResult, type ReviewDecision, type ReviewRequest } from "@harness/core";
import { announceApproval } from "../live";

/** Chains of agents set by hand (~/.mimi/chains, .mimi/chains): list them and run one. */
export const chainsRoute = new Hono();

/** A paused step waits here for the dashboard; after an hour the chain is cancelled. */
const PAUSE_MS = 60 * 60_000;
type Pause = { req: ReviewRequest; workspace: string; since: Date; decide: (d: ReviewDecision) => void };
const pauses = new Map<string, Pause>();

export function waitForReview(workspace: string) {
  return (req: ReviewRequest) =>
    new Promise<ReviewDecision>((resolve) => {
      const id = req.answer.runId;
      const timer = setTimeout(() => decide({ action: "cancel" }), PAUSE_MS);
      const decide = (d: ReviewDecision) => {
        clearTimeout(timer);
        pauses.delete(id);
        resolve(d);
      };
      pauses.set(id, { req, workspace, since: new Date(), decide });
    });
}

const workspaceOf = (ref: unknown) => (typeof ref === "string" && ref ? findWorkspace(getHistory(), ref) : undefined);

/** Steps waiting for review, oldest first: the answer and who gets it next. */
chainsRoute.get("/pauses", (c) => {
  const ref = c.req.query("workspace");
  const ws = workspaceOf(ref);
  if (ref && !ws) return c.json({ ok: false, error: "workspace_not_registered" }, 404);
  const list = [...pauses.values()]
    .filter((p) => !ws || p.workspace === ws.id)
    .map((p) => ({ runId: p.req.answer.runId, workspace: p.workspace, chain: p.req.chain, step: p.req.index + 1, total: p.req.total, agent: p.req.agent, nextAgent: p.req.nextAgent, route: p.req.answer.route, checks: p.req.answer.checks, output: p.req.answer.output, since: p.since }));
  return c.json({ ok: true, pauses: list });
});

/** The decision for a paused step: { action: continue | cancel | edit (output) | redo (feedback) }. */
chainsRoute.post("/pauses/:runId", async (c) => {
  const pause = pauses.get(c.req.param("runId"));
  if (!pause) return c.json({ ok: false, error: "pause_not_found" }, 404);
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as { action?: string; output?: unknown; feedback?: unknown };
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  let decision: ReviewDecision;
  if (b.action === "continue" || b.action === "cancel") decision = { action: b.action };
  else if (b.action === "edit" && text(b.output)) decision = { action: "edit", output: text(b.output).slice(0, 200_000) };
  else if (b.action === "redo" && text(b.feedback)) decision = { action: "redo", feedback: text(b.feedback).slice(0, 20_000) };
  else return c.json({ ok: false, error: "decision_invalid" }, 400);
  pause.decide(decision);
  return c.json({ ok: true, runId: c.req.param("runId"), action: decision.action });
});

chainsRoute.get("/", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  if (!ws) return c.json({ ok: false, error: "workspace_required" }, 400);
  const invalid: Array<{ name: string; scope: string; error: string }> = [];
  const chains = listChains(ws.path, ({ name, scope, error }) => invalid.push({ name, scope, error })).map(({ file, ...ch }) => ({ ...ch, shape: chainShape({ ...ch, file }), missing: missingAgents({ ...ch, file }, ws.path) }));
  return c.json({ ok: true, workspace: ws, chains, invalid });
});

/**
 * Runs a chain on a request. Without `wait`, answers 202 with the first step's
 * run once it exists: the steps are its chain (GET /runs/:id/chain). Approvals
 * of its steps wait in the dashboard, like any API run.
 */
chainsRoute.post("/:name/runs", async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { workspace?: string; input?: string; wait?: boolean; confirmLocalOnlyOff?: boolean; pauses?: string };
  const ws = workspaceOf(body.workspace);
  if (!ws) return c.json({ ok: false, error: body.workspace ? "workspace_not_registered" : "workspace_required" }, body.workspace ? 404 : 400);
  const input = typeof body.input === "string" ? body.input.trim() : "";
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);
  let chain;
  try {
    chain = loadChain(c.req.param("name"), ws.path);
  } catch (error) {
    return c.json({ ok: false, error: "chain_invalid", detail: error instanceof Error ? error.message : String(error) }, 422);
  }
  if (!chain) return c.json({ ok: false, error: "chain_not_found" }, 404);
  const missing = missingAgents(chain, ws.path);
  if (missing.length) return c.json({ ok: false, error: "agent_not_found", detail: missing }, 422);

  let first: (runId: string | null) => void = () => {};
  const started = new Promise<string | null>((r) => (first = r));
  const done: Promise<ChainResult> = runChain({
    cwd: ws.path,
    chain,
    input,
    source: "api",
    confirmLocalOnlyOff: body.confirmLocalOnlyOff === true,
    onApprovalRequest: announceApproval,
    review: waitForReview(ws.id),
    pauses: body.pauses === "all" || body.pauses === "skip" ? body.pauses : "ask",
    onEvent: (e) => e.type === "step_run" && e.index === 0 && first(e.runId),
  }).catch((error): ChainResult => ({
    status: "failed",
    error: errorText(error),
    output: "",
    rootRunId: null,
    steps: [],
  }));
  void done.then((r) => first(r.rootRunId));

  if (!body.wait) {
    const rootRunId = await started;
    if (!rootRunId) {
      const r = await done;
      return c.json({ ok: false, error: r.error }, 502);
    }
    return c.json({ ok: true, rootRunId, chain: chain.name }, 202);
  }
  const r = await done;
  return c.json({ ok: r.status === "done", chain: chain.name, ...r, steps: r.steps.map(({ output, ...s }) => ({ ...s, outputChars: output.length })) }, r.status === "done" ? 201 : 502);
});
