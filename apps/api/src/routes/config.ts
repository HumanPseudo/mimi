import { Hono, type Context } from "hono";
import { basename } from "node:path";
import {
  approveProposal,
  CONFIG_FILE_KINDS,
  citation,
  embedAccess,
  hasRag,
  ragStatus,
  searchWorkspace,
  decideApproval,
  getBudget,
  listApprovals,
  monthOf,
  setBudget,
  spendByAccount,
  spendByWorkspace,
  tables,
  createModelRuntime,
  credentialProblem,
  deleteConfigFile,
  findWorkspace,
  getHistory,
  hasIdentity,
  isLocalAccount,
  listAgents,
  listConfigVersions,
  listProposals,
  listSecrets,
  listSkills,
  loadAccounts,
  loadAgent,
  loadWorkspace,
  NOTES_INSTRUCTION,
  readConfigFile,
  readConfigVersion,
  rejectProposal,
  removeSecret,
  setSecret,
  writeConfigFile,
  type ConfigFileRef,
} from "@harness/core";
import { NameSchema } from "@harness/shared";
import { startIndex, startSkill } from "../live";

/** The dashboard's screens: every one reads and writes the same files as the CLI (D9). */
export const configRoute = new Hono();

export class HttpError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 422, code: string) {
    super(code);
  }
}

/** A registered workspace, by id or path. */
function workspaceOf(ref: unknown) {
  if (typeof ref !== "string" || !ref) throw new HttpError(400, "workspace_required");
  const ws = findWorkspace(getHistory(), ref);
  if (!ws) throw new HttpError(404, "workspace_not_registered");
  return ws;
}

function fileRef(q: Record<string, unknown>): ConfigFileRef {
  const kind = q.kind as ConfigFileRef["kind"];
  if (!CONFIG_FILE_KINDS.includes(kind)) throw new HttpError(400, "kind_invalid");
  const scope = q.scope === "global" ? "global" : "workspace";
  const needsWorkspace = kind !== "accounts" && !((kind === "agent" || kind === "skill") && scope === "global");
  const name = typeof q.name === "string" && q.name ? q.name : undefined;
  if ((kind === "agent" || kind === "skill") && !NameSchema.safeParse(name).success) throw new HttpError(400, "name_invalid");
  return { kind, scope, name, workspace: needsWorkspace ? workspaceOf(q.workspace).path : undefined };
}

const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, any>;

// --- Files: read with a hash, write with that hash, versions to undo ---

configRoute.get("/files", (c) => c.json({ ok: true, ...readConfigFile(fileRef(c.req.query())) }));

configRoute.put("/files", async (c) => {
  const b = await body(c);
  if (typeof b.content !== "string") throw new HttpError(400, "content_required");
  const { hash } = await writeConfigFile(fileRef(b), b.content, typeof b.hash === "string" ? b.hash : null);
  return c.json({ ok: true, hash });
});

configRoute.delete("/files", async (c) => {
  const b = await body(c);
  deleteConfigFile(fileRef(b), String(b.hash ?? ""));
  return c.json({ ok: true });
});

configRoute.get("/files/versions", (c) => c.json({ ok: true, versions: listConfigVersions(fileRef(c.req.query())) }));

configRoute.get("/files/version", (c) => {
  try {
    return c.json({ ok: true, content: readConfigVersion(fileRef(c.req.query()), c.req.query("id") ?? "") });
  } catch {
    throw new HttpError(404, "version_not_found");
  }
});

// --- Agents ---

configRoute.get("/agents", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  const agents = listAgents(ws.path).map(({ prompt, file, ...a }) => ({ ...a, promptChars: prompt.length }));
  return c.json({ ok: true, workspace: ws, agents });
});

/** What mimi appends to Pi's system prompt for this agent (Pi adds its base prompt, AGENTS.md and skills). */
configRoute.get("/agents/:name/preview", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  if (!NameSchema.safeParse(c.req.param("name")).success) throw new HttpError(400, "name_invalid");
  const agent = loadAgent(c.req.param("name"), ws.path);
  if (!agent) throw new HttpError(404, "agent_not_found");
  const workspace = loadWorkspace(ws.path);
  return c.json({
    ok: true,
    scope: agent.scope,
    model: agent.model ?? null,
    fallback: agent.fallback ?? [],
    localOnly: Boolean(workspace.config.localOnly || agent.localOnly),
    middlewares: agent.middlewares ?? workspace.config.middlewares ?? null,
    appended: [agent.prompt, NOTES_INSTRUCTION.trim()].filter(Boolean).join("\n\n"),
  });
});

// --- Accounts: state and credential check; the file itself goes through /files ---

configRoute.get("/accounts", async (c) => {
  const accounts = loadAccounts();
  const runtime = await createModelRuntime(accounts);
  return c.json({
    ok: true,
    accounts: Object.entries(accounts).map(([name, a]) => ({
      name,
      provider: a.provider,
      auth: a.auth,
      baseUrl: a.baseUrl ?? null,
      billing: a.billing ?? null,
      paused: Boolean(a.paused),
      local: isLocalAccount(a),
      problem: credentialProblem(a, runtime),
      models: (a.models ?? []).map((m) => (typeof m === "string" ? m : m.id)),
    })),
  });
});

// --- Secrets: write and remove only; there is no way to read one ---

configRoute.get("/secrets", (c) => c.json({ ok: true, initialized: hasIdentity(), names: listSecrets() }));

configRoute.put("/secrets/:name", async (c) => {
  const name = c.req.param("name");
  if (!NameSchema.safeParse(name).success) throw new HttpError(400, "name_invalid");
  const b = await body(c);
  if (typeof b.value !== "string" || !b.value) throw new HttpError(400, "value_required");
  if (!hasIdentity()) throw new HttpError(409, "identity_missing");
  await setSecret(name, b.value);
  return c.json({ ok: true });
});

configRoute.delete("/secrets/:name", (c) => {
  try {
    removeSecret(c.req.param("name"));
  } catch {
    throw new HttpError(404, "secret_not_found");
  }
  return c.json({ ok: true });
});

// --- Skills and the agent's proposals ---

configRoute.get("/skills", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  const view = (s: ReturnType<typeof listSkills>[number]) => ({ name: s.name, folder: basename(s.dir), description: s.description, run: s.run ?? null, scope: s.scope });
  return c.json({ ok: true, skills: listSkills(ws.path).map(view), proposals: listProposals(ws.path).map(view) });
});

configRoute.post("/skills/:name/run", async (c) => {
  const b = await body(c);
  const ws = workspaceOf(b.workspace);
  const args = Array.isArray(b.args) ? b.args.filter((a: unknown): a is string => typeof a === "string") : [];
  try {
    const runId = await startSkill(loadWorkspace(ws.path), c.req.param("name"), args);
    return c.json({ ok: true, runId }, 202);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
});

configRoute.post("/proposals/:name/:action{approve|reject}", async (c) => {
  const ws = workspaceOf((await body(c)).workspace);
  try {
    (c.req.param("action") === "approve" ? approveProposal : rejectProposal)(ws.path, c.req.param("name"));
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : String(error));
  }
  return c.json({ ok: true });
});

// --- Spend, limits and budgets ---

/** One month (`?month=2026-12`, default this one): spend per account against its limit, per workspace against its budget. */
configRoute.get("/usage", (c) => {
  const db = getHistory();
  const ym = c.req.query("month");
  if (ym && !/^\d{4}-\d{2}$/.test(ym)) throw new HttpError(400, "month_invalid");
  const month = monthOf(ym);
  const byAccount = spendByAccount(db, month);
  const byWorkspace = spendByWorkspace(db, month);
  let accounts: ReturnType<typeof loadAccounts> = {};
  try {
    accounts = loadAccounts();
  } catch {
    // spend is still worth showing with a broken accounts.json
  }
  const empty = { costUsd: 0, tokens: 0, requests: 0, errors: 0 };
  const names = [...new Set([...Object.keys(accounts), ...Object.keys(byAccount)])].sort();
  return c.json({
    ok: true,
    month: { from: month.from, to: month.to },
    accounts: names.map((name) => ({
      name,
      known: Boolean(accounts[name]),
      billing: accounts[name]?.billing ?? null,
      paused: Boolean(accounts[name]?.paused),
      limits: accounts[name]?.limits ?? null,
      spend: byAccount[name] ?? empty,
    })),
    workspaces: db
      .select()
      .from(tables.workspaces)
      .all()
      .map((w) => ({ id: w.id, name: w.name, path: w.path, budget: getBudget(db, w.id), spend: byWorkspace[w.id] ?? empty })),
  });
});

configRoute.put("/workspaces/:id/budget", async (c) => {
  const ws = workspaceOf(c.req.param("id"));
  const b = await body(c);
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  try {
    setBudget(getHistory(), ws.id, { monthlyUsd: num(b.monthlyUsd), monthlyTokens: num(b.monthlyTokens) === null ? null : Math.floor(num(b.monthlyTokens)!) });
  } catch {
    throw new HttpError(400, "budget_invalid");
  }
  return c.json({ ok: true, budget: getBudget(getHistory(), ws.id) });
});

// --- Approvals asked from dashboard or API sessions ---

configRoute.get("/approvals", (c) => {
  const status = c.req.query("status");
  if (status && !["pending", "approved", "denied", "expired"].includes(status)) throw new HttpError(400, "status_invalid");
  return c.json({ ok: true, approvals: listApprovals(getHistory(), { status: status as any, runId: c.req.query("runId") }) });
});

configRoute.post("/approvals/:id", async (c) => {
  const b = await body(c);
  if (typeof b.approve !== "boolean") throw new HttpError(400, "approve_required");
  if (!decideApproval(c.req.param("id"), b.approve)) throw new HttpError(409, "approval_not_pending");
  return c.json({ ok: true });
});

// --- RAG: the folder's index (.mimi/rag.json, edited through /files kind=rag) ---

configRoute.get("/rag", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  return c.json({ ok: true, configured: hasRag(ws.path), status: ragStatus(ws.path) });
});

/** Indexes in the background like a skill run: 202 with runId, output through /runs/{id}/events. */
configRoute.post("/rag/index", async (c) => {
  const b = await body(c);
  const ws = workspaceOf(b.workspace);
  if (!hasRag(ws.path)) throw new HttpError(409, "rag_not_configured");
  try {
    return c.json({ ok: true, runId: await startIndex(loadWorkspace(ws.path), b.full === true) }, 202);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
});

configRoute.get("/rag/search", async (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  const query = c.req.query("q")?.trim();
  if (!query) throw new HttpError(400, "q_required");
  const mode = c.req.query("mode");
  if (mode && !["grep", "vector", "hybrid"].includes(mode)) throw new HttpError(400, "mode_invalid");
  const workspace = loadWorkspace(ws.path);
  try {
    const r = await searchWorkspace({
      history: getHistory(),
      workspace,
      query,
      mode: mode as "grep" | "vector" | "hybrid" | undefined,
      topK: Number(c.req.query("topK")) || undefined,
      localOnly: Boolean(workspace.config.localOnly),
      access: embedAccess(),
    });
    return c.json({ ok: true, mode: r.mode, note: r.note, hits: r.hits.map((h) => ({ ...h, citation: citation(h) })) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(message === "rag_not_indexed" ? 409 : 400, message);
  }
});
