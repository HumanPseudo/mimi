import { Hono, type Context } from "hono";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  accountModels,
  agentWithModel,
  approveProposal,
  approveContextProposal,
  buildInventory,
  checkContext,
  inventoryBrief,
  readContextProposal,
  rejectContextProposal,
  captureEnvKeys,
  catalogProviders,
  initIdentity,
  unlockVault,
  vaultState,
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
import { AccountSchema, NameSchema } from "@harness/shared";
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
  const named = kind === "agent" || kind === "chain" || kind === "skill";
  const needsWorkspace = kind !== "accounts" && !((named || kind === "mcp") && scope === "global");
  const name = typeof q.name === "string" && q.name ? q.name : undefined;
  if (named && !NameSchema.safeParse(name).success) throw new HttpError(400, "name_invalid");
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

/** Sets an agent's model and fallback, keeping its prompt; creates the agent if it does not exist. */
configRoute.put("/agents/:name/model", async (c) => {
  const b = await body(c);
  if (typeof b.model !== "string" || !b.model) throw new HttpError(400, "model_required");
  const fallback = Array.isArray(b.fallback) ? b.fallback.filter((f: unknown) => typeof f === "string" && f) : [];
  const ref = fileRef({ kind: "agent", scope: b.scope, name: c.req.param("name"), workspace: b.workspace });
  const current = readConfigFile(ref);
  const { hash } = await writeConfigFile(ref, agentWithModel(current.exists ? current.content : null, b.model, fallback), current.hash);
  return c.json({ ok: true, hash });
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

/** Adds an account; a key, if given, becomes the secret of the same name (the account's auth). */
configRoute.post("/accounts", async (c) => {
  const b = await body(c);
  const name = String(b.name ?? "").trim();
  if (!NameSchema.safeParse(name).success) throw new HttpError(400, "name_invalid");
  const key = typeof b.key === "string" ? b.key.trim() : "";
  const parsed = AccountSchema.safeParse({
    provider: b.provider,
    auth: key ? `secret:${name}` : (b.auth ?? "none"),
    baseUrl: b.baseUrl || undefined,
    models: Array.isArray(b.models) && b.models.length ? b.models : undefined,
  });
  if (!parsed.success) throw new HttpError(422, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const ref = { kind: "accounts" as const, scope: "global" as const };
  const current = readConfigFile(ref);
  const accounts = current.exists ? JSON.parse(current.content) : {};
  if (accounts[name]) throw new HttpError(409, "account_exists");
  if (key) {
    if (!hasIdentity()) throw new HttpError(409, "identity_missing");
    await setSecret(name, key);
  }
  await writeConfigFile(ref, JSON.stringify({ ...accounts, [name]: parsed.data }, null, 2) + "\n", current.hash);
  captureEnvKeys(loadAccounts());
  return c.json({ ok: true });
});

/** What a model chain can use: `account/model` per account, and Pi's built-in providers for a new account. */
configRoute.get("/models", async (c) => c.json({ ok: true, models: await accountModels(), providers: await catalogProviders() }));

// --- Secrets: write and remove only; there is no way to read one ---

configRoute.get("/secrets", (c) => c.json({ ok: true, ...vaultState(), names: listSecrets() }));

/** First run from the dashboard: the passphrase-protected identity. It stays unlocked in this process. */
configRoute.post("/vault/init", async (c) => {
  const { passphrase } = await body(c);
  if (typeof passphrase !== "string") throw new HttpError(400, "passphrase_required");
  try {
    await initIdentity(passphrase);
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    if (code === "identity_exists") throw new HttpError(409, code);
    if (code === "passphrase_too_short") throw new HttpError(422, code);
    throw e;
  }
  await unlockVault(passphrase);
  return c.json({ ok: true, ...vaultState() });
});

/** Unlocks the vault for this API process, so sessions can use `secret:` accounts. */
configRoute.post("/vault/unlock", async (c) => {
  const { passphrase } = await body(c);
  if (typeof passphrase !== "string" || !passphrase) throw new HttpError(400, "passphrase_required");
  try {
    await unlockVault(passphrase);
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    if (code === "passphrase_invalid") throw new HttpError(422, code);
    if (code === "identity_missing") throw new HttpError(409, code);
    throw e;
  }
  return c.json({ ok: true, ...vaultState() });
});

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

// --- Folder context (/init) ---

/** The inventory (no model), the check of the context Pi loads, and /init's pending proposal. */
configRoute.get("/context", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  const inv = buildInventory(ws.path);
  const check = inv.loaded ? checkContext(ws.path, readFileSync(join(ws.path, inv.loaded), "utf8"), inv) : null;
  return c.json({ ok: true, inventory: inventoryBrief(inv), check, proposal: readContextProposal(ws.path) });
});

configRoute.post("/context/:action{approve|reject}", async (c) => {
  const ws = workspaceOf((await body(c)).workspace);
  if (!readContextProposal(ws.path)) throw new HttpError(404, "context_proposal_not_found");
  if (c.req.param("action") === "reject") {
    rejectContextProposal(ws.path);
    return c.json({ ok: true, written: [] });
  }
  try {
    return c.json({ ok: true, written: approveContextProposal(ws.path) });
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : String(error));
  }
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
