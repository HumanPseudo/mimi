import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { NameSchema, type MiddlewareEntry } from "@harness/shared";
import type { z } from "zod";
import { z as zod } from "zod";
import { mimiHome } from "./files";
import { redactDeep } from "./redact";

/**
 * A middleware is a name, a config schema and a function that returns a Pi
 * extension: its hooks (tool_call, tool_result, message_end, context, …) are
 * the middleware points. Built-in and user middlewares have the same shape;
 * user ones live in ~/.mimi/middlewares/<name>.ts as the default export, or as
 * `export default ({ z }) => ({ name, config, create })` to use mimi's zod
 * (that folder has no node_modules).
 */
export type Middleware<C extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string;
  config: C;
  create(config: z.output<C>, deps?: MiddlewareDeps): ExtensionFactory;
};

export type ApprovalRequest = { toolName: string; input: unknown; reason: string; timeoutMs: number; signal?: AbortSignal };

/** What the client running the session offers its middlewares. */
export type MiddlewareDeps = {
  /** Asks someone outside a terminal (the dashboard). Resolves false on denial, timeout or abort. */
  approve?: (request: ApprovalRequest) => Promise<boolean>;
};

export const defineMiddleware = <C extends z.ZodTypeAny>(m: Middleware<C>) => m;

/** Used when neither the agent nor the workspace lists middlewares. */
export const DEFAULT_MIDDLEWARES: MiddlewareEntry[] = ["approvals", "trim-results"];

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

/**
 * beforeTool: asks before tools that match `tools` (patterns) and before MCP
 * tools their server marks destructive. In the TUI it asks right there; from the
 * API it waits for a decision in the dashboard (`timeoutSec`, then denied);
 * in print mode there is nobody to ask, so the call is blocked.
 */
export const approvals = defineMiddleware({
  name: "approvals",
  config: zod
    .object({ tools: zod.array(zod.string()).default([]), mcpDestructive: zod.boolean().default(true), timeoutSec: zod.number().int().min(10).max(3600).default(300) })
    .strict(),
  create: (config, deps = {}) => (pi) => {
    const patterns = config.tools.map(glob);
    pi.on("tool_call", async (event, ctx) => {
      const listed = patterns.some((p) => p.test(event.toolName));
      const destructive =
        config.mcpDestructive &&
        event.toolName.startsWith("mcp__") &&
        pi.getAllTools().find((t) => t.name === event.toolName)?.annotations?.destructiveHint === true;
      if (!listed && !destructive) return;
      const why = destructive ? "el servidor la marca como destructiva" : "está en la lista de aprobaciones";
      let ok: boolean;
      if (ctx.hasUI) ok = await ctx.ui.confirm(`¿Permitir ${event.toolName}?`, `${why}\n${JSON.stringify(event.input ?? {}).slice(0, 400)}`);
      else if (deps.approve) ok = await deps.approve({ toolName: event.toolName, input: event.input, reason: why, timeoutMs: config.timeoutSec * 1000, signal: ctx.signal });
      else return { block: true, reason: `${event.toolName} requiere aprobación (${why}) y no hay nadie para aprobarla.` };
      return ok ? undefined : { block: true, reason: "El usuario no lo aprobó." };
    });
  },
});

/** afterTool: keeps the head and tail of huge tool results, so they do not eat the context. */
export const trimResults = defineMiddleware({
  name: "trim-results",
  config: zod.object({ maxChars: zod.number().int().min(1000).default(12000) }).strict(),
  create: (config) => (pi) => {
    pi.on("tool_result", (event) => {
      const parts = event.content ?? [];
      const total = parts.reduce((n, p: any) => n + (p.type === "text" ? p.text.length : 0), 0);
      if (total <= config.maxChars) return;
      return { content: parts.map((p: any) => (p.type === "text" ? { ...p, text: trimText(p.text, Math.floor((config.maxChars * p.text.length) / total)) } : p)) };
    });
  },
});

export function trimText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - head - tail} caracteres recortados por mimi …]\n\n${text.slice(-tail)}`;
}

/** Always on, always last: masks known secret values in tool results, finished messages and model context. */
export const redact = defineMiddleware({
  name: "redact",
  config: zod.object({}).strict(),
  create: () => (pi) => {
    pi.on("tool_result", (event) => {
      const content = redactDeep(event.content);
      return content === event.content ? undefined : { content };
    });
    pi.on("message_end", (event) => {
      const message = redactDeep(event.message);
      return message === event.message ? undefined : { message };
    });
    pi.on("context", (event) => {
      const messages = redactDeep(event.messages);
      return messages === event.messages ? undefined : { messages };
    });
  },
});

const BUILTIN: Record<string, Middleware> = { approvals, "trim-results": trimResults };

/** The listed middlewares in order, then redact. Unknown names or invalid config fail the session. */
export async function resolveMiddlewares(entries: MiddlewareEntry[], deps: MiddlewareDeps = {}): Promise<ExtensionFactory[]> {
  const factories: ExtensionFactory[] = [];
  for (const entry of entries) {
    const { name, ...raw } = typeof entry === "string" ? { name: entry } : entry;
    if (name === "redact") continue;
    const m = BUILTIN[name] ?? (await loadUserMiddleware(name));
    const parsed = m.config.safeParse(raw);
    if (!parsed.success) throw new Error(`middleware_config_invalid:${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    factories.push(m.create(parsed.data, deps));
  }
  factories.push(redact.create({}));
  return factories;
}

async function loadUserMiddleware(name: string): Promise<Middleware> {
  const file = join(mimiHome(), "middlewares", `${NameSchema.parse(name)}.ts`);
  if (!existsSync(file)) throw new Error(`middleware_not_found:${name}`);
  const exported = (await import(file)).default as Middleware | ((deps: { z: typeof zod }) => Middleware) | undefined;
  const m = typeof exported === "function" ? exported({ z: zod }) : exported;
  if (!m || typeof m.create !== "function" || !m.config) throw new Error(`middleware_invalid:${name}`);
  return m;
}
