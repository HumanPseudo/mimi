import { Hono, type Context } from "hono";
import { basename } from "node:path";
import {
  approveProposal,
  CONFIG_FILE_KINDS,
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
import { startSkill } from "../live";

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
