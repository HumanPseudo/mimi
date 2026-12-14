import { join, sep } from "node:path";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createBashToolDefinition,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  getAgentDir,
  hasTrustRequiringProjectResources,
  ModelRuntime,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type ExtensionFactory,
  type LoadedMcpConfig,
  type McpServerEntry,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
// Not in the package's "exports"; imported by path, so Pi's version is pinned.
import { loadMcpConfig } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { startSandbox, type SandboxConfig, type SandboxRuntime } from "@harness/sandbox";
import type { Account, AccountsFile } from "@harness/shared";
import { isLocalAccount, loadAccounts, modelsPath, takeEnvKeys, writeModelsJson } from "./accounts";
import { loadAgent, type Agent } from "./agents";
import { awaitApproval, type ApprovalRow } from "./approvals";
import { DEFAULT_MIDDLEWARES, resolveMiddlewares } from "./middleware";
import { addSecretValue } from "./redact";
import { proposeSkillExtension } from "./skills";
import { contextExtension, type ReviewModel } from "./context/extension";
import { citation, hasRag, indexWorkspace, loadRagConfig, ragStale, searchWorkspace, type EmbedAccess } from "./rag";
import { Type } from "typebox";
import { mimiHome } from "./files";
import { finishRun, lastRunWasLocalOnly, logSecretAccess, openHistory, recordSession, registerWorkspace, startRun, type History } from "./history";
import { Cooldown, pickRoute, shortError, type Route } from "./routing";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { accountOverLimit, workspaceOverBudget } from "./usage";
import { eq } from "drizzle-orm";
import { tables } from "./history";
import { hasIdentity, hasSecret, Vault } from "./secrets";
import { loadWorkspace, NOTES_INSTRUCTION, type Workspace } from "./workspace";

// Per process: env keys leave the environment once; the vault is unlocked once.
const envKeys = new Map<string, string>();
let vault: Vault | null = null;
let history: History | null = null;

export const getHistory = () => (history ??= openHistory());

/** Whether secrets can be used: an identity exists, and this process unlocked it. */
export const vaultState = () => ({ initialized: hasIdentity(), unlocked: vault !== null });

export async function unlockVault(passphrase: string) {
  vault ??= await Vault.unlock(passphrase, (name) => logSecretAccess(getHistory(), name));
}

export class SessionError extends Error {
  constructor(code: string, readonly detail?: unknown) {
    super(code);
  }
}

export type OpenSessionOptions = {
  cwd: string;
  source: "cli" | "api";
  agent?: string;
  /** Asked only when the chain needs a secret and the vault is locked. */
  passphrase?: () => Promise<string>;
  /** Asked when the folder has resources that need trust and Pi has no saved decision. */
  askTrust?: (path: string) => Promise<boolean>;
  /** Required to drop localOnly after a localOnly run in the same workspace. */
  confirmLocalOnlyOff?: boolean;
  /** Pi session files: persisted (CLI) or in memory (API). */
  persistSessions?: boolean;
  sandbox?: SandboxConfig | null;
  /**
   * Set by a client that can approve outside a terminal (the API): tool calls
   * that need approval wait for a decision instead of being blocked.
   */
  onApprovalRequest?: (request: ApprovalRow) => void;
  run?: { title?: string | null; parentRunId?: string | null; targetScope?: string | null; meta?: Record<string, unknown> };
};

export type OpenSession = {
  runtime: AgentSessionRuntime;
  workspace: Workspace;
  workspaceId: string;
  agent: Agent;
  route: Route;
  routingReason: string;
  localOnly: boolean;
  sandbox: SandboxRuntime | null;
  /** The run of the active Pi session (a new run after /new, /resume or /fork). */
  runId(): string;
  /** Why mimi stopped the last turn (workspace budget, or every account over its limit), or null. */
  limitStop(): string | null;
  close(status?: "done" | "failed" | "cancelled", error?: string): Promise<void>;
};

function chainOf(agent: Agent) {
  return [...(agent.model ? [agent.model] : []), ...(agent.fallback ?? [])];
}

export async function openSession(opts: OpenSessionOptions): Promise<OpenSession> {
  const workspace = loadWorkspace(opts.cwd);
  const accounts = loadAccounts();
  captureEnvKeys(accounts);

  const agentName = opts.agent ?? workspace.config.agent ?? "default";
  const agent = loadAgent(agentName, workspace.path);
  if (!agent) throw new SessionError("agent_not_found", agentName);
  const localOnly = Boolean(workspace.config.localOnly || agent.localOnly);

  const db = getHistory();
  const workspaceId = registerWorkspace(db, workspace);
  const overBudget = workspaceOverBudget(db, workspaceId);
  if (overBudget) throw new SessionError("budget_exceeded", overBudget);
  // .mimi/ is writable by the agent: dropping localOnly must come from the user.
  if (!localOnly && !opts.confirmLocalOnlyOff && lastRunWasLocalOnly(db, workspaceId)) {
    throw new SessionError("local_only_downgrade");
  }

  const modelRuntime = await createModelRuntime(accounts);
  const chain = chainOf(agent);
  const down = await unreachableLocalAccounts(accounts, chain, workspace.config.accounts);
  const cooldown = new Cooldown();
  const routeWith = (cool: boolean) =>
    pickRoute({
      chain,
      accounts,
      workspace: workspace.config,
      localOnly,
      credential: (name, account, modelId) =>
        (cool ? cooldown.why(name) : null) ??
        (down.has(name) ? "no responde" : null) ??
        credentialProblem(account, modelRuntime) ??
        // Without a way to ask for the passphrase (API), a locked vault means no key.
        (authParts(account).kind === "secret" && !vault && !opts.passphrase ? "almacén de secretos bloqueado" : null) ??
        (modelRuntime.getModel(account.baseUrl ? name : account.provider, modelId) ? null : "modelo desconocido") ??
        accountOverLimit(db, name, account),
    });
  // An account cooling down after a failure is used only when nothing else is left.
  const route = () => {
    const r = routeWith(true);
    return r.ok ? r : routeWith(false);
  };
  const picked = route();
  if (!picked.ok) throw new SessionError(picked.error, picked.skipped);

  // The chosen account may ask for the passphrase; fallbacks get a secret only if the vault is already open.
  await deliverKeys(modelRuntime, accounts, [picked.route.account], opts.passphrase);
  await deliverKeys(modelRuntime, accounts, chain.map((ref) => ref.slice(0, ref.indexOf("/"))));

  // Order: the listed middlewares, mimi's tools, Pi's MCP stack, then redact (last on every hook).
  let currentRun = "";
  let limitStop: string | null = null;
  const piToAccount = new Map(Object.entries(accounts).map(([n, a]) => [a.baseUrl ? n : a.provider, n]));
  const middlewares = await resolveMiddlewares(agent.middlewares ?? workspace.config.middlewares ?? DEFAULT_MIDDLEWARES, {
    approve: opts.onApprovalRequest ? (req) => awaitApproval(db, currentRun || null, req, opts.onApprovalRequest) : undefined,
  });
  const redactLast = middlewares.pop()!;
  let notify: ((message: string) => void) | null = null;
  const noteSwitch = (note: string, to: Route) => {
    if (!currentRun) return;
    const row = db.select({ reason: tables.runs.routingReason }).from(tables.runs).where(eq(tables.runs.id, currentRun)).get();
    db.update(tables.runs)
      .set({ account: to.account, model: to.modelId, routingReason: [row?.reason, note].filter(Boolean).join("; ") })
      .where(eq(tables.runs.id, currentRun))
      .run();
    notify?.(`mimi: ${note}`);
  };
  // The agent is a Pi virtual model: every request walks the chain again, so an
  // account over its limit, or one that failed with 429/5xx/network on Pi's
  // automatic retry, hands over to the next one in the middle of the run.
  modelRuntime.registerVirtualModel({
    provider: "mimi",
    id: agent.name,
    name: `${agent.name} (mimi)`,
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    contextWindow: modelRuntime.getModel(picked.route.piProvider, picked.route.modelId)?.contextWindow,
    maxTokens: modelRuntime.getModel(picked.route.piProvider, picked.route.modelId)?.maxTokens,
    route(request) {
      const failed = request.failed;
      const failedAccount = failed && piToAccount.get(failed.model.provider);
      if (failedAccount && isRetryableAssistantError(failed.message)) cooldown.set(failedAccount, shortError(failed.message.errorMessage));
      const current = failed?.model ?? request.previous?.model;
      const next = route();
      const model = next.ok ? modelRuntime.getModel(next.route.piProvider, next.route.modelId) : undefined;
      if (!next.ok || !model) {
        // Nothing usable: the retry stays on the failed model (Pi's own backoff), or the request fails.
        if (current) return { model: current, thinkingLevel: request.thinkingLevel };
        throw new Error(`ninguna cuenta disponible: ${next.skipped.map((s) => `${s.ref}: ${s.why}`).join("; ")}`);
      }
      if (current && (current.provider !== model.provider || current.id !== model.id)) {
        const from = piToAccount.get(current.provider) ?? current.provider;
        const why = next.skipped.find((s) => s.ref.startsWith(`${from}/`))?.why ?? "vuelve a estar disponible";
        noteSwitch(`${from}: ${why} → ${next.route.account}/${next.route.modelId}`, next.route);
      }
      return { model, thinkingLevel: request.thinkingLevel };
    },
  });
  // The budget is checked before every turn, not only at routing: a long session can cross it.
  const limits: ExtensionFactory = (pi) => {
    pi.on("agent_start", () => void (limitStop = null));
    pi.on("turn_start", async (_event, ctx) => {
      notify = ctx.hasUI ? (m) => ctx.ui.notify(m, "warning") : null;
      const stop = (why: string) => {
        limitStop = why;
        if (ctx.hasUI) ctx.ui.notify(`mimi: ${why}`, "error");
        ctx.abort();
      };
      const budget = workspaceOverBudget(db, workspaceId);
      if (budget) return stop(budget);
      // Only for the agent's own virtual model: a model picked by hand with /model is the user's call.
      if (ctx.model?.provider !== "mimi") return;
      const next = route();
      if (!next.ok) stop(`ninguna cuenta disponible: ${next.skipped.map((s) => `${s.ref}: ${s.why}`).join("; ")}`);
    });
  };
  // /init drafts are reviewed once by the `reviewer` agent's model (a local one under localOnly).
  const reviewerAgent = agent.name === "reviewer" ? null : loadAgent("reviewer", workspace.path);
  const reviewerRef = reviewerAgent?.model;
  const reviewerAccount = reviewerRef ? reviewerRef.slice(0, reviewerRef.indexOf("/")) : null;
  if (reviewerAccount && accounts[reviewerAccount] && (!localOnly || isLocalAccount(accounts[reviewerAccount]))) {
    await deliverKeys(modelRuntime, accounts, [reviewerAccount]);
  }
  const review = (): ReviewModel | null => {
    if (!reviewerRef || !reviewerAccount) return null;
    const account = accounts[reviewerAccount];
    if (!account || account.paused || (localOnly && !isLocalAccount(account)) || down.has(reviewerAccount)) return null;
    const model = modelRuntime.getModel(account.baseUrl ? reviewerAccount : account.provider, reviewerRef.slice(reviewerAccount.length + 1));
    return model ? { model, label: reviewerRef } : null;
  };
  const context = contextExtension({ exclude: workspace.config.exclude ?? [], review });
  const rag = hasRag(workspace.path);
  const extensions = [limits, ...middlewares, proposeSkillExtension(), context, ...(rag ? [ragExtension(workspace, localOnly, () => currentRun)] : []), createCodemodeExtension(), createToolSearchExtension(), mcpExtension(agent), redactLast];

  const agentDir = getAgentDir();
  const trusted = await resolveTrust(workspace.path, agentDir, opts.askTrust);

  let sandbox: SandboxRuntime | null = null;
  if (opts.sandbox) {
    if (agent.tools && !agent.tools.includes("bash")) throw new SessionError("sandbox_requires_bash_tool");
    sandbox = await startSandbox(opts.sandbox);
  }

  let stopRecording: (() => void) | null = null;

  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntime,
      resourceLoaderOptions: {
        // The user's personal Pi extensions and global skills stay out of mimi.
        noExtensions: true,
        extensionFactories: extensions,
        skillsOverride: (base) => ({ ...base, skills: base.skills.filter((s) => s.filePath.startsWith(cwd + sep)) }),
        appendSystemPromptOverride: (base) => [...base, agent.prompt, NOTES_INSTRUCTION].filter(Boolean),
      },
    });
    const created = await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      model: modelRuntime.getModel("mimi", agent.name),
      ...(sandbox
        ? {
            tools: ["bash"],
            customTools: [
              createBashToolDefinition(sandbox.info.workingDir, { operations: sandbox.operations, exposeSessionEnvironment: false }) as unknown as ToolDefinition,
            ],
          }
        : agent.tools
          ? // An allowlist would also switch off mimi's own tools and the ones MCP needs.
            { tools: [...agent.tools, "propose_skill", "tool_search", "codemode", ...(rag ? ["search"] : [])] }
          : {}),
    });

    // One Pi session = one run: a replacement closes the previous run.
    stopRecording?.();
    if (currentRun) finishRun(db, currentRun, { status: "done" });
    currentRun = startRun(db, {
      workspaceId,
      source: opts.source,
      agent: agent.name,
      account: picked.route.account,
      model: picked.route.modelId,
      routingReason: picked.reason,
      localOnly,
      title: opts.run?.title ?? null,
      input: "",
      parentRunId: opts.run?.parentRunId ?? null,
      targetScope: opts.run?.targetScope ?? null,
      metaJson: JSON.stringify({ skipped: picked.skipped, trusted, sandbox: sandbox?.info ?? null, piSession: sessionManager.getSessionFile?.() ?? null, ...opts.run?.meta }),
    });
    stopRecording = recordSession(db, currentRun, created.session, (p) => piToAccount.get(p) ?? p);
    return { ...created, services, diagnostics: services.diagnostics };
  };

  try {
    const sessionManager = opts.persistSessions
      ? SessionManager.create(workspace.path, join(mimiHome(), "sessions"))
      : SessionManager.inMemory(workspace.path);
    const runtime = await createAgentSessionRuntime(createRuntime, { cwd: workspace.path, agentDir, sessionManager });
    let closed = false;
    return {
      runtime,
      workspace,
      workspaceId,
      agent,
      route: picked.route,
      routingReason: picked.reason,
      localOnly,
      sandbox,
      runId: () => currentRun,
      limitStop: () => limitStop,
      async close(status = "done", error) {
        if (closed) return;
        closed = true;
        stopRecording?.();
        finishRun(db, currentRun, { status, error: error ?? null });
        await runtime.dispose().catch(() => undefined);
        await sandbox?.close();
      },
    };
  } catch (error) {
    if (currentRun) finishRun(db, currentRun, { status: "failed", error: String(error) });
    await sandbox?.close();
    throw error;
  }
}

/** Pi's model runtime over mimi's own models.json, regenerated from accounts.json. */
export async function createModelRuntime(accounts: AccountsFile) {
  writeModelsJson(accounts);
  // refreshOnCreate runs the availability check that hasConfiguredAuth reads (no network: allowModelNetwork stays off).
  return ModelRuntime.create({ modelsPath: modelsPath(), refreshOnCreate: true });
}

const authParts = (account: Account) => {
  const i = account.auth.indexOf(":");
  return i < 0 ? { kind: account.auth, ref: "" } : { kind: account.auth.slice(0, i), ref: account.auth.slice(i + 1) };
};

/**
 * The models each account can use, as `account/model` refs: an account's own
 * list when it has an endpoint, else Pi's catalog for its provider.
 */
export async function accountModels() {
  const accounts = loadAccounts();
  const runtime = await createModelRuntime(accounts);
  return Object.entries(accounts).flatMap(([name, a]) =>
    runtime.getAllModels(a.baseUrl ? name : a.provider).map((m) => ({ ref: `${name}/${m.id}`, account: name, id: m.id, name: m.name ?? m.id, paused: Boolean(a.paused) })),
  );
}

/** Pi's built-in providers with how many models its catalog has for each. */
export async function catalogProviders() {
  const accounts = loadAccounts(); // not {}: that would rewrite models.json without the accounts
  const own = new Set(Object.entries(accounts).filter(([, a]) => a.baseUrl).map(([n]) => n));
  const runtime = await createModelRuntime(accounts);
  const count = new Map<string, number>();
  for (const m of runtime.getAllModels()) if (!own.has(m.provider)) count.set(m.provider, (count.get(m.provider) ?? 0) + 1);
  return [...count].map(([id, models]) => ({ id, models })).sort((a, b) => a.id.localeCompare(b.id));
}

/** Why an account's credential is unavailable, or null. Never reads a secret. */
export function credentialProblem(account: Account, modelRuntime: ModelRuntime): string | null {
  const { kind, ref } = authParts(account);
  if (kind === "env" && !envKeys.has(ref)) return `falta la variable ${ref}`;
  if (kind === "secret" && !hasSecret(ref)) return `no existe el secreto ${ref}`;
  if (kind === "pi-login" && !modelRuntime.hasConfiguredAuth(account.provider)) return `sin login de Pi para ${account.provider}`;
  return null;
}

/** Moves the `env:` keys of these accounts out of the environment (see takeEnvKeys). */
export function captureEnvKeys(accounts: AccountsFile) {
  for (const [k, v] of takeEnvKeys(accounts)) envKeys.set(k, v);
}

/**
 * Hands Pi the keys of these accounts, in memory, so a fallback or /model switch
 * to them works. Secrets need the vault: unlocked once, and only when `passphrase`
 * is given; without it, secret accounts are skipped while the vault is locked.
 */
export async function deliverKeys(modelRuntime: ModelRuntime, accounts: AccountsFile, accountNames: string[], passphrase?: () => Promise<string>) {
  for (const name of new Set(accountNames)) {
    const account = accounts[name];
    if (!account || account.paused || credentialProblem(account, modelRuntime)) continue;
    const { kind, ref } = authParts(account);
    const provider = account.baseUrl ? name : account.provider;
    if (kind === "none") await modelRuntime.setRuntimeApiKey(provider, "local"); // Pi wants some credential
    else if (kind === "env") {
      addSecretValue(envKeys.get(ref)!);
      await modelRuntime.setRuntimeApiKey(provider, envKeys.get(ref)!);
    }
    else if (kind === "secret") {
      if (!vault) {
        if (!passphrase) continue;
        await unlockVault(await passphrase());
      }
      const key = await vault!.get(ref);
      addSecretValue(key);
      await modelRuntime.setRuntimeApiKey(provider, key);
    }
  }
}

/**
 * Endpoint and key for an account's /embeddings (RAG). The key stays in this
 * process, like the ones handed to Pi. `pi-login` accounts have no API key.
 */
export function embedAccess(passphrase?: () => Promise<string>): EmbedAccess {
  return async (name) => {
    const accounts = loadAccounts();
    const account = accounts[name];
    if (!account) throw new Error(`cuenta de embeddings desconocida: ${name}`);
    if (account.paused) throw new Error(`la cuenta ${name} está en pausa`);
    let baseUrl = account.baseUrl;
    if (!baseUrl) {
      const runtime = await createModelRuntime(accounts);
      baseUrl = runtime.getAllModels(account.provider)[0]?.baseUrl;
      if (!baseUrl) throw new Error(`Pi no conoce el endpoint de ${account.provider}; da baseUrl a la cuenta ${name}`);
    }
    const { kind, ref } = authParts(account);
    let key: string | null = null;
    if (kind === "env") {
      captureEnvKeys(accounts);
      key = envKeys.get(ref) ?? null;
      if (!key) throw new Error(`falta la variable ${ref}`);
    } else if (kind === "secret") {
      if (!vault) {
        if (!passphrase) throw new Error("vault_locked");
        await unlockVault(await passphrase());
      }
      key = await vault!.get(ref);
    } else if (kind === "pi-login") throw new Error(`${name} usa pi-login, que no sirve para embeddings`);
    if (key) addSecretValue(key);
    return { account, baseUrl, key };
  };
}

/** The `search` tool over the folder's index (.mimi/rag.json). */
function ragExtension(workspace: Workspace, localOnly: boolean, runId: () => string): ExtensionFactory {
  return (pi) => {
    // Input RAG: fresh index, then the prompt's passages go in before the run starts.
    pi.on("before_agent_start", async (event, ctx) => {
      const config = loadRagConfig(workspace.path);
      if (config.autoIndex && ragStale(workspace.path, workspace.config.exclude)) {
        try {
          const r = await indexWorkspace({ history: getHistory(), workspace, access: embedAccess(), source: "cli" });
          if (ctx.hasUI && (r.stats.added || r.stats.updated || r.stats.removed)) ctx.ui.notify(`mimi: índice al día (${r.stats.added} nuevos, ${r.stats.updated} cambiados, ${r.stats.removed} quitados)`, "info");
        } catch (error) {
          if (ctx.hasUI) ctx.ui.notify(`mimi: no se pudo reindexar: ${error instanceof Error ? error.message : error}`, "warning");
        }
      }
      if (config.inject !== "context" || event.messageType !== "user" || !event.prompt?.trim() || event.prompt.startsWith("/")) return;
      try {
        const r = await searchWorkspace({ history: getHistory(), workspace, query: event.prompt, localOnly, access: embedAccess(), runId: runId() || null });
        if (!r.hits.length) return;
        return {
          message: {
            customType: "mimi-rag",
            display: false,
            content:
              "Pasajes de los documentos de este proyecto que pueden servir para la petición (búsqueda automática; cítalos como (archivo, p. N) si los usas, e ignóralos si no vienen al caso):\n\n" +
              r.hits.map((h, i) => `[${i + 1}] ${citation(h)}\n${h.text}`).join("\n\n---\n\n"),
          },
        };
      } catch {
        return; // no index yet: the search tool says so when the agent asks
      }
    });
    pi.registerTool({
      name: "search",
      label: "Search documents",
      description:
        "Search this project's indexed documents (the sources of .mimi/rag.json: papers, PDFs, notes, transcripts). " +
        "Returns the most relevant passages, each with its file and page. Use it before answering questions about the documents, " +
        "and cite every passage you rely on as (file, p. N).",
      parameters: Type.Object({
        query: Type.String({ description: "What to look for, in the documents' language" }),
        topK: Type.Optional(Type.Number({ description: "How many passages (default from rag.json)" })),
      }),
      async execute(_id, params) {
        const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...(isError ? { isError } : {}) });
        try {
          const r = await searchWorkspace({ history: getHistory(), workspace, query: params.query, topK: params.topK, localOnly, access: embedAccess(), runId: runId() || null });
          const note = r.note ? `\n\n(${r.note})` : "";
          if (!r.hits.length) return text(`Sin resultados para "${params.query}".${note}`);
          return text(r.hits.map((h, i) => `[${i + 1}] ${citation(h)}\n${h.text}`).join("\n\n---\n\n") + note);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message === "rag_not_indexed") return text("Esta carpeta aún no tiene índice. Pide al usuario que ejecute: mimi index", true);
          return text(`No se pudo buscar: ${message}`, true);
        }
      },
    });
  };
}

/** Local endpoints (Ollama, llama.cpp) are often just off: ask them before routing to them. */
async function unreachableLocalAccounts(accounts: AccountsFile, chain: string[], remap: Record<string, string> = {}) {
  const names = new Set(chain.map((ref) => ref.slice(0, ref.indexOf("/"))));
  for (const n of [...names]) if (accounts[n] && remap[accounts[n].provider]) names.add(remap[accounts[n].provider]);
  const down = new Set<string>();
  await Promise.all(
    [...names]
      .filter((n) => accounts[n] && isLocalAccount(accounts[n]))
      .map((n) =>
        fetch(`${accounts[n].baseUrl!.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(1000) }).catch(() => down.add(n)),
      ),
  );
  return down;
}

export async function resolveTrust(path: string, agentDir: string, ask?: (path: string) => Promise<boolean>): Promise<boolean> {
  if (!hasTrustRequiringProjectResources(path)) return false;
  // Pi's own trust store: `pi` and `mimi` share the decision for a folder.
  const store = new ProjectTrustStore(agentDir);
  const saved = store.get(path);
  if (saved !== null || !ask) return saved === true;
  const decision = await ask(path);
  store.set(path, decision);
  return decision;
}

/**
 * MCP from mcp.json (global + trusted project), limited to the agent's `mcp:`
 * list. Servers without an explicit exposure are `deferred`: their tool schemas
 * reach the model only after tool_search loads them (a DAW has many tools).
 */
function mcpExtension(agent: Agent): ExtensionFactory {
  const allow = agent.mcp ? new Set(agent.mcp) : null;
  return createMcpExtension({
    loadConfig: (ctx): LoadedMcpConfig => {
      const config: LoadedMcpConfig = loadMcpConfig({ agentDir: getAgentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() });
      const servers = config.servers
        .filter((s) => !allow || allow.has(s.name))
        .map((s): McpServerEntry => (s.config.exposure ? s : { ...s, config: { ...s.config, exposure: "deferred" } }));
      return { ...config, servers };
    },
  });
}
