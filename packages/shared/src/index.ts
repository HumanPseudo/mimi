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
  })
  .strict();

export type AuthRef = z.infer<typeof AuthRefSchema>;
export type Account = z.infer<typeof AccountSchema>;
export type AccountsFile = z.infer<typeof AccountsFileSchema>;
export type AccountModel = z.infer<typeof AccountModelSchema>;
export type AgentFrontmatter = z.infer<typeof AgentFrontmatterSchema>;
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;
export type MiddlewareEntry = z.infer<typeof MiddlewareEntrySchema>;
