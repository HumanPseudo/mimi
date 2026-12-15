import { z } from "zod";

/** Account, agent and secret names: also used as file names and Pi provider IDs. */
export const NameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "minúsculas, dígitos y guiones");

/** Where an account's credential comes from. Never the credential itself. */
export const AuthRefSchema = z.union([
  z.string().regex(/^secret:[a-z0-9][a-z0-9-]{0,62}$/),
  z.string().regex(/^env:[A-Za-z_][A-Za-z0-9_]*$/),
  z.literal("pi-login"),
  z.literal("none"),
]);

export const AccountModelSchema = z.union([
  z.string().min(1),
  z
    .object({
      id: z.string().min(1),
      name: z.string().optional(),
      contextWindow: z.number().int().positive().optional(),
      maxTokens: z.number().int().positive().optional(),
      reasoning: z.boolean().optional(),
      input: z.array(z.enum(["text", "image"])).optional(),
      cost: z
        .object({ input: z.number(), output: z.number(), cacheRead: z.number().optional(), cacheWrite: z.number().optional() })
        .optional(),
    })
    .strict(),
]);

/**
 * One identity at a provider. With `baseUrl`, the account becomes its own Pi
 * provider (ID = account name) and lists its models. Without it, the account
 * uses Pi's built-in provider and catalog, so only one such account per provider.
 */
export const AccountSchema = z
  .object({
    provider: z.string().min(1),
    auth: AuthRefSchema,
    billing: z.enum(["free", "api", "subscription", "local"]).optional(),
    /** Per calendar month. Over a limit, routing skips the account (the next model of the chain answers). */
    limits: z.object({ monthlyUsd: z.number().nonnegative().optional(), monthlyTokens: z.number().int().nonnegative().optional() }).strict().optional(),
    baseUrl: z.string().url().optional(),
    api: z.string().min(1).optional(),
    models: z.array(AccountModelSchema).optional(),
    paused: z.boolean().optional(),
  })
  .strict()
  .refine((a) => !a.baseUrl || (a.models && a.models.length > 0), { message: "una cuenta con baseUrl necesita models" });

/** ~/.mimi/accounts.json */
export const AccountsFileSchema = z.record(NameSchema, AccountSchema);

/** A model reference: `<account>/<model id>`; the model id may contain slashes. */
export const ModelRefSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*\/.+$/, "formato cuenta/modelo");

/**
 * A middleware by name, or `{ name, ...config }`. The list order is the order
 * they run in; `redact` is always on and runs last.
 */
export const MiddlewareEntrySchema = z.union([NameSchema, z.object({ name: NameSchema }).passthrough()]);

/** Frontmatter of ~/.mimi/agents/<name>.md and .mimi/agents/<name>.md */
export const AgentFrontmatterSchema = z
  .object({
    description: z.string().optional(),
    model: ModelRefSchema.optional(),
    fallback: z.array(ModelRefSchema).optional(),
    /** Pi tool names. Omitted: Pi's defaults. */
    tools: z.array(z.string().min(1)).optional(),
    /** Servers of mcp.json this agent may use. Omitted: all. */
    mcp: z.array(z.string().min(1)).optional(),
    localOnly: z.boolean().optional(),
    /** Replaces the workspace's list. */
    middlewares: z.array(MiddlewareEntrySchema).optional(),
    /** What this agent gets as input (from the user or from the agent that delegates to it). */
    receives: z.string().min(1).optional(),
    /** What its final answer must contain: the agent that delegated reads only this. */
    returns: z.string().min(1).optional(),
    /** Agents it may hand work to with the `delegate` tool; each runs as a child run. */
    delegates: z.array(NameSchema).optional(),
  })
  .strict();

/**
 * One step of a chain: an agent, with what this chain changes of it. The
 * step's final answer is the next step's input.
 */
export const ChainStepSchema = z
  .object({
    agent: NameSchema,
    /** This chain only: another model chain for the agent. */
    model: ModelRefSchema.optional(),
    fallback: z.array(ModelRefSchema).optional(),
    /** This chain only: the step runs local-only (and so do the steps after it). */
    localOnly: z.boolean().optional(),
    /** This chain only: replaces the agent's `delegates`. */
    delegates: z.array(NameSchema).optional(),
    /** The step picks who goes next among these agents (ends with `Siguiente: <agente>`). */
    next: z.array(NameSchema).min(1).optional(),
    /** The step's task. {{input}}: the user's request; {{previous}} and {{previous_agent}}: the step before. */
    task: z.string().min(1).optional(),
    /** Stop after this step for the user to review its answer: continue, edit it, ask for changes or cancel. */
    pause: z.boolean().optional(),
    /** The step's bash runs in the workspace's lab microVM (`lab` in .mimi/config.json), on a copy of the folder. */
    sandbox: z.boolean().optional(),
  })
  .strict();

/** Frontmatter of ~/.mimi/chains/<name>.md and .mimi/chains/<name>.md; the body is shared instructions. */
export const ChainFrontmatterSchema = z
  .object({
    description: z.string().optional(),
    steps: z.array(ChainStepSchema).min(1).max(10),
  })
  .strict();

export type ChainStep = z.infer<typeof ChainStepSchema>;
export type ChainFrontmatter = z.infer<typeof ChainFrontmatterSchema>;

/** Roles mimi fills with an agent: `context-reviewer` reviews /init drafts. */
export const ROLES = ["context-reviewer"] as const;

/**
 * The authorized lab of a workspace: what may be tested and the microVM that
 * tests it. Every host must be named in targetScope (checked at launch).
 */
export const LabConfigSchema = z
  .object({
    /** Who authorized what: the systems by name, IP or CIDR, in words. */
    targetScope: z.string().trim().min(1).max(2000),
    /** Exact hosts, IPs or a.b.c.* the microVM may reach; nothing else. */
    allowHosts: z.array(z.string().trim().min(1)).min(1).max(64),
    image: z.string().trim().min(1).default("mi-lab-tools:latest"),
    cpus: z.number().int().min(1).max(16).optional(),
    memoryMb: z.number().int().min(128).max(65536).optional(),
    timeoutSeconds: z.number().int().min(30).max(14400).optional(),
    /** Copy the folder into the microVM (without excluded, sensitive or personal files). */
    shareFolder: z.boolean().default(true),
    /** The guest folder whose files come back, to <evidenceDir>/<run>/ of the workspace. */
    evidenceDir: z
      .string()
      .regex(/^[\w.-]+(\/[\w.-]+)*$/)
      .refine((p) => !p.split("/").includes(".."), "sin ..")
      .default("evidencias"),
  })
  .strict();

/** .mimi/config.json */
export const WorkspaceConfigSchema = z
  .object({
    agent: NameSchema.optional(),
    localOnly: z.boolean().optional(),
    /** Provider → account, e.g. { "nvidia": "nvidia-u" }: models of that provider use this account. */
    accounts: z.record(z.string().min(1), NameSchema).optional(),
    middlewares: z.array(MiddlewareEntrySchema).optional(),
    /** Role → agent, e.g. { "context-reviewer": "code-reviewer" }. Without it, the agent named like the role. */
    roles: z.record(z.enum(ROLES), NameSchema).optional(),
    /**
     * Paths or globs (relative to the folder) that nothing of mimi reads: the
     * context inventory, the RAG and the agent's file tools. Personal documents,
     * evidence that must not leave the machine.
     */
    exclude: z.array(z.string().min(1)).optional(),
    lab: LabConfigSchema.optional(),
    /**
     * Seconds a cloud model may take to start answering before the request fails
     * and the agent's chain moves to its next model. 0: Pi's default (5 min, with
     * the SDK's own retries). Default 120.
     */
    modelTimeoutSec: z.number().int().min(0).max(3600).optional(),
    /** Skills of the library (~/.mimi/skills) this folder uses, besides its own .pi/skills. */
    skills: z.array(NameSchema).optional(),
  })
  .strict();

/**
 * .mimi/rag.json: which files of the folder the agent can search, and how.
 * Every step is chosen here; switching grep → hybrid is an edit, not code.
 */
export const RagConfigSchema = z
  .object({
    /** Globs from the folder; `!` excludes. Hidden folders and node_modules are never read. */
    sources: z.array(z.string().min(1)).min(1),
    /** Extension → "text", "pdftotext" or the name of a skill whose script prints the text (\f between pages). */
    extract: z.record(z.string().regex(/^[a-z0-9]+$/), z.string().min(1)).optional(),
    chunk: z
      .object({
        strategy: z.enum(["markdown-headings", "page", "fixed"]).default("markdown-headings"),
        maxTokens: z.number().int().min(50).max(8000).default(800),
        overlap: z.number().int().min(0).default(100),
      })
      .strict()
      .default({}),
    /** Any account with an OpenAI-compatible /embeddings endpoint. In a localOnly folder it must be local. */
    embed: z
      .object({
        account: NameSchema,
        model: z.string().min(1),
        /** Send input_type passage/query (asymmetric models such as NVIDIA's). */
        inputType: z.boolean().optional(),
        batchSize: z.number().int().min(1).max(256).default(32),
      })
      .strict()
      .optional(),
    retrieve: z
      .object({ mode: z.enum(["grep", "vector", "hybrid"]).default("grep"), topK: z.number().int().min(1).max(50).default(8) })
      .strict()
      .default({}),
    /** tool: the agent gets a `search` tool. context: also, the passages for each prompt go in before the run. */
    inject: z.enum(["tool", "context"]).default("tool"),
    /** Before a run, reindex if a source changed (incremental: only changed files are read and embedded). */
    autoIndex: z.boolean().default(false),
    store: z.literal("sqlite").optional(),
  })
  .strict()
  .refine((c) => c.retrieve.mode === "grep" || c.embed, { message: "retrieve.mode vector o hybrid necesita embed", path: ["retrieve", "mode"] });

export type RagConfig = z.infer<typeof RagConfigSchema>;
export type AuthRef = z.infer<typeof AuthRefSchema>;
export type Account = z.infer<typeof AccountSchema>;
export type AccountsFile = z.infer<typeof AccountsFileSchema>;
export type AccountModel = z.infer<typeof AccountModelSchema>;
export type AgentFrontmatter = z.infer<typeof AgentFrontmatterSchema>;
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;
export type LabConfig = z.infer<typeof LabConfigSchema>;
export type MiddlewareEntry = z.infer<typeof MiddlewareEntrySchema>;
