import { sep } from "node:path";
import {
  createAgentSession,
  createBashToolDefinition,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai/compat";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { startSandbox, type SandboxConfig, type SandboxRuntime } from "./sandbox";

export type { SandboxConfig, SandboxInfo, SandboxRuntime } from "./sandbox";
export {
  assertAllowHostsWithinScope,
  normalizeAllowHosts,
  startSandbox,
} from "./sandbox";

type AgentSession = Awaited<ReturnType<typeof createAgentSession>>["session"];

export type HarnessSession = AgentSession & {
  /** Stops and removes the Matchlock microVM, when one was created. */
  close(): Promise<void>;
  sandbox?: SandboxRuntime;
};

export type HarnessModelConfig = {
  providerName: string;
  providerKind?: string | null;
  modelKey: string;
  displayName: string;
  baseUrl: string | null;
  apiKeyEnvRef?: string | null; // e.g. env:NVIDIA_API_KEY (reference name only)
  contextWindow?: number | null;
  inputCostPer1mMicro?: number | null;
  outputCostPer1mMicro?: number | null;
  supportsTools?: boolean | null;
};

function resolveApiKey(authRef?: string | null): { apiKey?: string; envName?: string } {
  if (!authRef) return {};
  const m = /^env:(.+)$/.exec(authRef.trim());
  if (!m) return {};
  const envName = m[1];
  const apiKey = process.env[envName];
  return { apiKey: apiKey || undefined, envName };
}

function providerIdFor(cfg: HarnessModelConfig): string {
  return cfg.providerName.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

function toModel(cfg: HarnessModelConfig): {
  model?: Model<any>;
  apiKey?: string;
  providerId?: string;
  local: boolean;
  missingEnv?: string;
} {
  const { apiKey, envName } = resolveApiKey(cfg.apiKeyEnvRef);
  if (cfg.apiKeyEnvRef && envName && !apiKey) {
    return { local: false, missingEnv: envName };
  }

  const providerId = providerIdFor(cfg);
  const local = cfg.providerKind === "local";
  const model: Model<any> = {
    id: cfg.modelKey,
    name: cfg.displayName || cfg.modelKey,
    api: "openai-completions",
    provider: providerId,
    baseUrl: cfg.baseUrl ?? "",
    reasoning: false,
    input: ["text"],
    cost: {
      input: (cfg.inputCostPer1mMicro ?? 0) / 1_000_000,
      output: (cfg.outputCostPer1mMicro ?? 0) / 1_000_000,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: cfg.contextWindow ?? 128000,
    maxTokens: Math.min(8192, cfg.contextWindow ?? 8192),
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
  };

  return { model, apiKey, providerId, local };
}

export async function createHarnessSession(roleConfig: {
  allowedTools: string[];
  systemPrompt?: string | null;
  model?: HarnessModelConfig | null;
  sandbox?: SandboxConfig | null;
  /** Project folder for tools and AGENTS.md discovery. Default: process.cwd() */
  cwd?: string | null;
}): Promise<HarnessSession> {
  const cwd = roleConfig.cwd ?? process.cwd();
  // ponytail: Anthropic is used exactly as Pi has it configured (catalog model +
  // Pi's own credentials). The harness passes no key for it.
  const anthropic = roleConfig.model ? providerIdFor(roleConfig.model) === "anthropic" : false;
  const built = roleConfig.model && !anthropic ? toModel(roleConfig.model) : null;
  if (built?.missingEnv) {
    throw new Error(`missing_api_key_env:${built.missingEnv}`);
  }

  const modelRuntime = roleConfig.model
    ? await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false })
    : undefined;

  let model = built?.model;

  if (modelRuntime && anthropic) {
    const key = roleConfig.model!.modelKey;
    model = modelRuntime.getModel("anthropic", key);
    if (!model) throw new Error(`unknown_pi_model:anthropic/${key}`);
  } else if (modelRuntime && built?.providerId && (built.apiKey || built.local)) {
    // Pi requires a configured credential even when the provider needs none.
    // Local OpenAI-compatible runtimes accept any bearer token; cloud providers
    // use the key resolved from the account's env reference.
    modelRuntime.registerProvider(built.providerId, {
      name: roleConfig.model?.providerName ?? built.providerId,
      baseUrl: roleConfig.model?.baseUrl ?? undefined,
      api: "openai-completions",
      apiKey: built.apiKey ?? "local",
      authHeader: !built.local,
    });
  }

  const requestedTools = roleConfig.allowedTools.map((name) => name.trim()).filter(Boolean);
  let allowedTools = requestedTools;
  let sandbox: SandboxRuntime | null = null;

  if (roleConfig.sandbox) {
    // Host-side read/grep/edit would escape the microVM. Only the sandboxed
    // bash tool may run while a sandbox is attached.
    if (!requestedTools.includes("bash")) {
      throw new Error("sandbox_requires_bash_tool");
    }
    sandbox = await startSandbox(roleConfig.sandbox);
    allowedTools = ["bash"];
  }

  try {
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: getAgentDir(),
      // Runs must not depend on the user's interactive Pi setup (extensions,
      // MCP servers). Auth still comes from agentDir/auth.json via ModelRuntime.
      noExtensions: true,
      // Same for skills: keep only the project's own (e.g. <project>/.pi/skills).
      skillsOverride: (base) => ({
        ...base,
        skills: base.skills.filter((skill) => skill.filePath.startsWith(cwd + sep)),
      }),
      systemPromptOverride: () => roleConfig.systemPrompt ?? "",
    });
    await loader.reload();

    const customTools: ToolDefinition[] = sandbox
      ? [
          createBashToolDefinition(sandbox.info.workingDir, {
            operations: sandbox.operations,
            exposeSessionEnvironment: false,
          }) as unknown as ToolDefinition,
        ]
      : [];

    const { session } = await createAgentSession({
      cwd,
      sessionManager: SessionManager.inMemory(),
      tools: allowedTools,
      resourceLoader: loader,
      customTools,
      ...(modelRuntime ? { modelRuntime } : {}),
      ...(model ? { model } : {}),
    });

    let closed = false;
    const harnessSession = Object.assign(session, {
      sandbox: sandbox ?? undefined,
      async close() {
        if (closed) return;
        closed = true;
        await sandbox?.close();
      },
    });

    return harnessSession as HarnessSession;
  } catch (error) {
    await sandbox?.close();
    throw error;
  }
}