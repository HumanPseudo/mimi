import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai/compat";

export type HarnessModelConfig = {
  providerName: string;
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

function toModel(cfg: HarnessModelConfig): { model?: Model<any>; missingEnv?: string } {
  const { apiKey, envName } = resolveApiKey(cfg.apiKeyEnvRef);
  if (cfg.apiKeyEnvRef && envName && !apiKey) {
    return { missingEnv: envName };
  }

  const model: Model<any> = {
    id: cfg.modelKey,
    name: cfg.displayName || cfg.modelKey,
    api: "openai-completions",
    provider: cfg.providerName.toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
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

  return { model };
}

export async function createHarnessSession(roleConfig: {
  allowedTools: string[];
  systemPrompt?: string | null;
  model?: HarnessModelConfig | null;
}) {
  const built = roleConfig.model ? toModel(roleConfig.model) : null;
  if (built?.missingEnv) {
    throw new Error(`missing_api_key_env:${built.missingEnv}`);
  }

  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: getAgentDir(),
    systemPromptOverride: () => roleConfig.systemPrompt ?? "",
  });
  await loader.reload();

  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    tools: roleConfig.allowedTools,
    resourceLoader: loader,
    ...(built?.model ? { model: built.model } : {}),
  });
  return session;
}