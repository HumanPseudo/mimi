import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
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
import { agentContract, loadAgent, roleAgent, type Agent } from "./agents";
import { delegateExtension, delegationProblem, type AgentAnswer, type Delegation } from "./delegate";
import { checkOutput, checkToolErrors, runOutcome } from "./outcome";
import { runChainWith, type ChainResult, type RunChainOptions } from "./chains";
import { awaitApproval, type ApprovalRow } from "./approvals";
import { DEFAULT_MIDDLEWARES, resolveMiddlewares, type ApprovalRequest } from "./middleware";
import { addSecretValue } from "./redact";
import { enabledLibrarySkills } from "./skill-library";
import { proposeSkillExtension } from "./skills";
import { contextExtension, type Reviewer } from "./context/extension";
import { citation, hasRag, indexWorkspace, loadRagConfig, ragStale, searchWorkspace, type EmbedAccess } from "./rag";
import { Type } from "typebox";
import { mimiHome } from "./files";
import { finishRun, lastRunWasLocalOnly, logSecretAccess, mergeRunMeta, openHistory, recordSession, registerWorkspace, reopenRun, startRun, textOf, type History } from "./history";
import { Cooldown, failureWhy, fileCooldownStore, pickRoute, type Route } from "./routing";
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
  /** Pi session files: persisted in ~/.mimi/sessions, or in memory (delegated runs). */
  persistSessions?: boolean;
  /** Continue a finished run from its saved Pi session: same run, same conversation. */
  resume?: { runId: string; sessionFile: string };
  /** Pi extensions of the client itself, such as the CLI's startup header. */
  extensions?: ExtensionFactory[];
  sandbox?: SandboxConfig | null;
  /**
   * Set by a client that can approve outside a terminal (the API): tool calls
   * that need approval wait for a decision instead of being blocked.
   */
  onApprovalRequest?: (request: ApprovalRow) => void;
  run?: { title?: string | null; parentRunId?: string | null; targetScope?: string | null; meta?: Record<string, unknown> };
  /** A delegated session: localOnly is inherited (it can only turn on). */
  inheritLocalOnly?: boolean;
  /** A chain step: what the chain changes of the agent for this run only. */
  agentOverride?: Partial<Pick<Agent, "model" | "fallback" | "delegates" | "localOnly">>;
  /** Asks in a terminal outside Pi's TUI (a chain in the CLI); onApprovalRequest wins when both are set. */
  approve?: (request: ApprovalRequest) => Promise<boolean>;
  /** Where this session sits in a delegation; omitted for a session the user opened. */
  delegation?: Delegation;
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
  /** Problems the procedural check found in the last final answer (0 tokens). */
  outputChecks(): string[];
  close(status?: "done" | "failed" | "cancelled", error?: string): Promise<void>;
};

const sessionsDir = () => join(mimiHome(), "sessions");
const sessionFileOk = (file: string) => resolve(file).startsWith(sessionsDir() + sep) && existsSync(file);

/**
 * The saved Pi session a finished run can continue from, or null: a run still
 * running belongs to whoever has it open, and a sandbox cannot be rebuilt.
 */
export function savedSession(run: { status: string; metaJson: string | null }): string | null {
  if (run.status === "running") return null;
  let meta: { piSession?: unknown; sandbox?: unknown };
  try {
    meta = JSON.parse(run.metaJson ?? "{}");
  } catch {
    return null;
  }
  if (meta.sandbox || typeof meta.piSession !== "string") return null;
  return sessionFileOk(meta.piSession) ? meta.piSession : null;
}

export const DEFAULT_MODEL_TIMEOUT_SEC = 120;
/** Model turns the /init reviewer gets before it must answer. */
export const REVIEW_MAX_TURNS = 8;

/**
 * The request timeout for a session, or null for Pi's default. A cloud model
 * that does not start answering in time fails with a retryable timeout, so the
 * virtual model routes the retry to the chain's next model (and pauses the
 * account) instead of waiting on Pi's 5 minutes times the SDK's own retries.
 * Chains of only local models keep Pi's default: a CPU model can take long to start.
 */
export function stallTimeoutMs(chain: string[], accounts: AccountsFile, sec = DEFAULT_MODEL_TIMEOUT_SEC): number | null {
  if (sec === 0) return null;
  const cloud = chain.some((ref) => {
    const account = accounts[ref.slice(0, ref.indexOf("/"))];
    return account && !isLocalAccount(account);
  });
  return cloud ? sec * 1000 : null;
}

function chainOf(agent: Agent) {
  return [...(agent.model ? [agent.model] : []), ...(agent.fallback ?? [])];
}

export async function openSession(opts: OpenSessionOptions): Promise<OpenSession> {
  const workspace = loadWorkspace(opts.cwd);
  const accounts = loadAccounts();
  captureEnvKeys(accounts);

  const agentName = opts.agent ?? workspace.config.agent ?? "default";
  const loaded = loadAgent(agentName, workspace.path);
  if (!loaded) throw new SessionError("agent_not_found", agentName);
  const override = Object.fromEntries(Object.entries(opts.agentOverride ?? {}).filter(([, v]) => v !== undefined));
  const agent: Agent = { ...loaded, ...override };
  // Why the run is local-only: only a workspace or agent setting that disappears is a downgrade.
  const localOnlyFrom = [
    ...(workspace.config.localOnly ? ["workspace"] : []),
    ...(loaded.localOnly ? ["agent"] : []),
    ...(override.localOnly && !loaded.localOnly ? ["chain"] : []),
    ...(opts.inheritLocalOnly ? ["inherited"] : []),
  ];
  const localOnly = localOnlyFrom.length > 0;
  const delegation: Delegation = opts.delegation ?? { depth: 0, ancestry: [agent.name] };

  if (opts.resume && !sessionFileOk(opts.resume.sessionFile)) throw new SessionError("session_not_found");
  const db = getHistory();
  const workspaceId = registerWorkspace(db, workspace);
  const overBudget = workspaceOverBudget(db, workspaceId);
  if (overBudget) throw new SessionError("budget_exceeded", overBudget);
  // .mimi/ is writable by the agent: dropping localOnly must come from the user.
  if (!localOnly && !opts.confirmLocalOnlyOff && lastRunWasLocalOnly(db, workspaceId, agent.name)) {
    throw new SessionError("local_only_downgrade");
  }

  const modelRuntime = await createModelRuntime(accounts);
  const chain = chainOf(agent);
  const down = await unreachableLocalAccounts(accounts, chain, workspace.config.accounts);
  const cooldown = accountPauses();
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
    approve: opts.onApprovalRequest ? (req) => awaitApproval(db, currentRun || null, req, opts.onApprovalRequest) : opts.approve,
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
      if (failedAccount && isRetryableAssistantError(failed.message)) cooldown.set(failedAccount, failureWhy(failed.message.errorMessage));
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
    // A reply that overflowed the model's context is dropped to compact and retry:
    // when compacting fails, this is the only trace of why the turn ended.
    pi.on("session_compact_failed", (event) => {
      if (event.reason !== "overflow" || event.aborted) return;
      limitStop = `la conversación no cabe en el contexto del modelo: ${event.errorMessage ?? "no se pudo compactar"}`;
    });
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
  // Other agents run as child runs: their own routing (chain, fallback, keys,
  // limits), and they inherit localOnly, the target scope and the sandbox.
  const askChild = (to: string, task: string, signal: AbortSignal | undefined, title: string, maxTurns?: number) =>
    askAgent({
      maxTurns,
      cwd: workspace.path,
      source: opts.source,
      agent: to,
      task,
      signal,
      title,
      passphrase: opts.passphrase,
      onApprovalRequest: opts.onApprovalRequest,
      approve: opts.approve,
      parent: { runId: currentRun, agent: agent.name, localOnly, targetScope: opts.run?.targetScope ?? null, sandbox: opts.sandbox ?? null, delegation },
    });
  const tryLoad = (name: string) => {
    try {
      return loadAgent(name, workspace.path);
    } catch {
      return null;
    }
  };
  const peers = (agent.delegates ?? []).map(tryLoad).filter((a): a is Agent => a !== null);
  const delegate = agent.delegates?.length
    ? [
        delegateExtension({
          agent,
          ask: async (to, task, signal) => {
            const problem = delegationProblem({ from: agent, to: tryLoad(to), toName: to, at: delegation, parentLocalOnly: localOnly });
            if (problem) throw new SessionError("delegation_refused", problem);
            return askChild(to, task, signal, `delegado por ${agent.name}`);
          },
        }),
      ]
    : [];
  // /init drafts are reviewed once by the `context-reviewer` role, as a child run.
  const review = (): Reviewer | null => {
    let reviewer: Agent | null;
    try {
      reviewer = roleAgent("context-reviewer", workspace.path, workspace.config.roles, ["reviewer"]);
    } catch (error) {
      return { label: "context-reviewer", ask: async () => Promise.reject(error) };
    }
    if (!reviewer || reviewer.name === agent.name) return null;
    const to = reviewer;
    return {
      label: `agente ${to.name}`,
      ask: async (prompt, signal) => {
        const problem = delegationProblem({ from: agent, to, toName: to.name, at: delegation, parentLocalOnly: localOnly, listed: false });
        if (problem) throw new SessionError("delegation_refused", problem);
        // The draft and its cited lines are in the prompt: a review is a few checks, not a new investigation.
        return askChild(to.name, prompt, signal, "revisión de /init", REVIEW_MAX_TURNS);
      },
    };
  };
  const context = contextExtension({ exclude: workspace.config.exclude ?? [], review });
  // Every final answer gets a procedural check (0 tokens): mixed scripts, cited files that do not exist.
  let lastChecks: string[] = [];
  const outputCheck: ExtensionFactory = (pi) => {
    pi.on("agent_end", (event, ctx) => {
      const msgs = event.messages as Array<{ role?: string; content?: unknown; stopReason?: string }>;
      const final = [...msgs].reverse().find((m) => m.role === "assistant");
      if (!final || final.stopReason === "error" || final.stopReason === "aborted") return;
      const prompt = textOf([...msgs].reverse().find((m) => m.role === "user")?.content);
      lastChecks = [...checkToolErrors(msgs), ...checkOutput(textOf(final.content), { cwd: workspace.path, prompt })];
      if (currentRun) mergeRunMeta(db, currentRun, { outputChecks: lastChecks });
      if (lastChecks.length && ctx.hasUI) ctx.ui.notify(`mimi: revisa la respuesta:\n- ${lastChecks.join("\n- ")}`, "warning");
    });
  };
  const rag = hasRag(workspace.path);
  const extensions = [limits, ...middlewares, proposeSkillExtension(), context, ...delegate, outputCheck, ...(rag ? [ragExtension(workspace, localOnly, () => currentRun)] : []), createCodemodeExtension(), createToolSearchExtension(), mcpExtension(agent), redactLast, ...(opts.extensions ?? [])];

  const agentDir = getAgentDir();
  const trusted = await resolveTrust(workspace.path, agentDir, opts.askTrust);

  let sandbox: SandboxRuntime | null = null;
  if (opts.sandbox) {
    if (agent.tools && !agent.tools.includes("bash")) throw new SessionError("sandbox_requires_bash_tool");
    sandbox = await startSandbox(opts.sandbox);
  }

  let stopRecording: (() => void) | null = null;
  let resumeRun = opts.resume?.runId ?? "";
  let currentSession: { messages: readonly unknown[] } | null = null;

  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });
    const timeout = stallTimeoutMs(chain, accounts, workspace.config.modelTimeoutSec);
    if (timeout) {
      // On this instance only: the user's Pi settings file is never written, and
      // Pi's reloads (which rebuild its settings and drop applyOverrides) keep it.
      const providerRetry = settingsManager.getProviderRetrySettings.bind(settingsManager);
      settingsManager.getProviderRetrySettings = () => ({ ...providerRetry(), timeoutMs: timeout, maxRetries: 0 });
    }
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntime,
      resourceLoaderOptions: {
        // The user's personal Pi extensions and global skills stay out of mimi;
        // the library's skills come in only when the folder enables them.
        noExtensions: true,
        extensionFactories: extensions,
        skillsOverride: (base) => {
          const own = base.skills.filter((s) => s.filePath.startsWith(cwd + sep));
          const names = new Set(own.map((s) => s.name));
          const library = enabledLibrarySkills(workspace.config.skills);
          return { skills: [...own, ...library.skills.filter((s) => !names.has(s.name))], diagnostics: [...base.diagnostics, ...library.diagnostics] };
        },
        appendSystemPromptOverride: (base) => [...base, agent.prompt, agentContract(agent, peers), NOTES_INSTRUCTION].filter(Boolean),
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
            { tools: [...agent.tools, "propose_skill", "propose_context", "tool_search", "codemode", ...(agent.delegates?.length ? ["delegate"] : []), ...(rag ? ["search"] : [])] }
          : {}),
    });

    // One Pi session = one run: a replacement closes the previous run.
    stopRecording?.();
    if (currentRun) {
      const previous = runOutcome(currentSession?.messages ?? [], { limitStop });
      finishRun(db, currentRun, { status: previous.status, error: previous.error });
    }
    currentSession = created.session;
    if (resumeRun) {
      currentRun = resumeRun;
      resumeRun = "";
      reopenRun(db, currentRun);
      mergeRunMeta(db, currentRun, { resumedAt: new Date().toISOString(), resumedWith: `${picked.route.account}/${picked.route.modelId}` });
    } else currentRun = startRun(db, {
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
      metaJson: JSON.stringify({ skipped: picked.skipped, ...(localOnly ? { localOnlyFrom } : {}), ...(delegation.depth ? { delegation } : {}), ...(Object.keys(override).length ? { agentOverride: override } : {}), trusted, sandbox: sandbox?.info ?? null, piSession: sessionManager.getSessionFile?.() ?? null, ...opts.run?.meta }),
    });
    stopRecording = recordSession(db, currentRun, created.session, (p) => piToAccount.get(p) ?? p);
    return { ...created, services, diagnostics: services.diagnostics };
  };

  try {
    const sessionManager = opts.resume
      ? SessionManager.open(opts.resume.sessionFile, sessionsDir(), workspace.path)
      : opts.persistSessions
        ? SessionManager.create(workspace.path, sessionsDir())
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
      outputChecks: () => lastChecks,
      async close(status = "done", error) {
        if (closed) return;
        closed = true;
        stopRecording?.();
        finishRun(db, currentRun, { status, error: error ?? null });
        await runtime.dispose().catch(() => undefined);
        // The guest's evidence folder comes back to <evidenceDir>/<run>/: regular files only.
        const evidenceDir = sandbox?.info.evidenceDir ? join(sandbox.info.evidenceDir, currentRun) : null;
        const evidence = await sandbox?.close(evidenceDir ? join(workspace.path, evidenceDir) : undefined);
        if (evidence && evidenceDir) mergeRunMeta(db, currentRun, { evidence: { dir: evidenceDir, files: evidence.files } });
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

/** Accounts that just failed with 429/5xx, paused for every session and process (~/.mimi/cooldown.json). */
export const accountPauses = () => new Cooldown(undefined, undefined, fileCooldownStore(join(mimiHome(), "cooldown.json")));

/** Why an account's credential is unavailable, or null. Never reads a secret. */
export function credentialProblem(account: Account, modelRuntime: ModelRuntime): string | null {
  const { kind, ref } = authParts(account);
  // Pi's own endpoint for the provider is in the cloud: it wants a key, and "none" sends a placeholder (401).
  if (kind === "none" && !account.baseUrl) {
    const endpoint = modelRuntime.getAllModels(account.provider)[0]?.baseUrl;
    if (endpoint && !isLocalAccount({ ...account, baseUrl: endpoint })) return `${account.provider} está en la nube y pide una clave: guárdala con mimi secret set y usa auth secret:<nombre>`;
  }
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
// Input passages may take this share of the model's context (≈3 characters a token):
// a 16k local model with 8 long passages had no room left for its own tool results.
const RAG_CONTEXT_SHARE = 0.2;
const CHARS_PER_TOKEN = 3;

/** The passages, best first, that fit the share of the context window; always the first one, cut if needed. */
export function fitPassages(passages: string[], contextWindow: number | undefined): string[] {
  if (!contextWindow) return passages;
  let room = Math.floor(contextWindow * RAG_CONTEXT_SHARE * CHARS_PER_TOKEN);
  const kept: string[] = [];
  for (const p of passages) {
    if (p.length > room) {
      if (!kept.length) kept.push(`${p.slice(0, room)}…`);
      break;
    }
    kept.push(p);
    room -= p.length;
  }
  return kept;
}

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
        const passages = r.hits.map((h, i) => `[${i + 1}] ${citation(h)}\n${h.text}`);
        const kept = fitPassages(passages, ctx.model?.contextWindow);
        const left = passages.length - kept.length;
        return {
          message: {
            customType: "mimi-rag",
            display: false,
            content:
              "Pasajes de los documentos de este proyecto que pueden servir para la petición (búsqueda automática; cítalos como (archivo, p. N) si los usas, e ignóralos si no vienen al caso):\n\n" +
              kept.join("\n\n---\n\n") +
              (left ? `\n\n(${left} pasaje(s) más no caben en el contexto de este modelo: pídelos con la herramienta search si hacen falta.)` : ""),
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

export type AskAgentOptions = {
  cwd: string;
  source: "cli" | "api";
  agent: string;
  task: string;
  title?: string;
  signal?: AbortSignal;
  passphrase?: () => Promise<string>;
  onApprovalRequest?: (request: ApprovalRow) => void;
  approve?: (request: ApprovalRequest) => Promise<boolean>;
  agentOverride?: OpenSessionOptions["agentOverride"];
  /** A chain step: its own place in a delegation (steps follow each other, they do not nest). */
  delegation?: Delegation;
  /** For a run without a parent (a chain's first step). */
  confirmLocalOnlyOff?: boolean;
  meta?: Record<string, unknown>;
  /** Called with the child's run id as soon as it exists (before the task runs). */
  onStart?: (runId: string) => void;
  /** The session that asks: the child is its child run and inherits from it. */
  parent?: { runId: string; agent: string; localOnly: boolean; targetScope: string | null; sandbox: SandboxConfig | null; delegation: Delegation };
  /** A lab chain step: the scope it records and, for a sandboxed step, its microVM (instead of the parent's). */
  lab?: { targetScope: string; sandbox: SandboxConfig | null };
  /**
   * Model turns before the agent must answer: its tools go away and it is told
   * to deliver what it has. Two turns later it is stopped.
   */
  maxTurns?: number;
};

const TURN_LIMIT_MESSAGE =
  "Límite de pasos alcanzado: ya no tienes herramientas. Entrega ahora tu respuesta final con lo que ya comprobaste, en el formato pedido.";

/** The maxTurns of askAgent on a session: returns the unsubscribe. */
function limitTurns(session: OpenSession["runtime"]["session"], maxTurns: number) {
  let turns = 0;
  return session.subscribe((event) => {
    if (event.type !== "turn_end") return;
    turns += 1;
    if (turns === maxTurns) {
      session.setActiveToolsByName([]);
      void session.steer(TURN_LIMIT_MESSAGE).catch(() => {});
    } else if (turns >= maxTurns + 2) {
      void session.abort();
    }
  });
}

/**
 * One task for one agent, start to finish, as its own run: the same routing as
 * any session (chain, fallback, keys, limits, budget). Nobody can answer its
 * approval prompts in a terminal, so those wait for the dashboard or are blocked.
 */
export async function askAgent(opts: AskAgentOptions): Promise<AgentAnswer> {
  const parent = opts.parent;
  const s = await openSession({
    cwd: opts.cwd,
    source: opts.source,
    agent: opts.agent,
    passphrase: opts.passphrase,
    onApprovalRequest: opts.onApprovalRequest,
    approve: opts.approve,
    agentOverride: opts.agentOverride,
    persistSessions: false,
    sandbox: opts.lab ? opts.lab.sandbox : (parent?.sandbox ?? null),
    inheritLocalOnly: parent?.localOnly,
    // The parent already passed the localOnly check; a cloud parent's children may be cloud too.
    confirmLocalOnlyOff: parent ? !parent.localOnly : opts.confirmLocalOnlyOff,
    delegation: opts.delegation ?? (parent ? { depth: parent.delegation.depth + 1, ancestry: [...parent.delegation.ancestry, opts.agent] } : undefined),
    run: { title: opts.title ?? null, parentRunId: parent?.runId || null, targetScope: opts.lab?.targetScope ?? parent?.targetScope ?? null, meta: { ...(parent && !opts.meta?.chain ? { delegatedBy: parent.agent } : {}), ...opts.meta } },
  });
  opts.onStart?.(s.runId());
  let cancelled = false;
  const abort = () => {
    cancelled = true;
    void s.runtime.session.abort();
  };
  if (opts.signal?.aborted) abort();
  opts.signal?.addEventListener("abort", abort, { once: true });
  const stopLimit = opts.maxTurns ? limitTurns(s.runtime.session, opts.maxTurns) : null;
  let outcome;
  try {
    if (!cancelled) await s.runtime.session.prompt(opts.task);
    outcome = runOutcome(s.runtime.session.messages, { limitStop: s.limitStop(), cancelled });
  } catch (error) {
    outcome = { status: "failed" as const, error: error instanceof Error ? error.message : String(error), output: "" };
  } finally {
    opts.signal?.removeEventListener("abort", abort);
    stopLimit?.();
  }
  const runId = s.runId();
  await s.close(outcome.status, outcome.error ?? undefined);
  return { ...outcome, runId, agent: opts.agent, route: s.routingReason, localOnly: s.localOnly, checks: s.outputChecks() };
}


/**
 * A chain as runs: each step through askAgent (its own routing), the step
 * before as its parent, local-only carried forward.
 */
export async function runChain(opts: RunChainOptions): Promise<ChainResult> {
  if (!opts.lab && opts.chain.steps.some((s) => s.sandbox)) throw new SessionError("lab_required", "un paso de la cadena va en la microVM del laboratorio: lánzala desde Laboratorio");
  let reached = 0;
  const result = await runChainWith({
    note: (runId, fields) => mergeRunMeta(getHistory(), runId, fields),
    ...opts,
    onEvent: (e) => {
      if (e.type === "step_end") reached = Math.max(reached, e.index + 1);
      opts.onEvent?.(e);
    },
    run: ({ agent, task, title, agentOverride, parent, sandbox, onStart }) =>
      askAgent({
        onStart,
        cwd: opts.cwd,
        source: opts.source,
        agent,
        task,
        title,
        signal: opts.signal,
        passphrase: opts.passphrase,
        onApprovalRequest: opts.onApprovalRequest,
        approve: opts.approve,
        agentOverride,
        confirmLocalOnlyOff: opts.confirmLocalOnlyOff,
        // Steps follow each other: each one may delegate as if the user had opened it.
        delegation: { depth: 0, ancestry: [agent] },
        meta: { chain: opts.chain.name, ...(sandbox ? { labStep: true } : {}) },
        lab: opts.lab ? { targetScope: opts.lab.targetScope, sandbox: sandbox ? opts.lab.sandbox : null } : undefined,
        // After a step the user reviewed at a pause, local-only does not carry over (they read what goes on).
        parent: parent ? { runId: parent.runId, agent: parent.agent, localOnly: parent.localOnly && !parent.released, targetScope: null, sandbox: null, delegation: { depth: 0, ancestry: [parent.agent] } } : undefined,
      }),
  });
  // The root run says how the whole chain ended: the dashboard stops waiting on it.
  if (result.rootRunId) {
    mergeRunMeta(getHistory(), result.rootRunId, {
      chainEnd: { status: result.status, error: result.error, steps: reached, at: new Date().toISOString() },
    });
  }
  return result;
}
