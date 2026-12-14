import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { AgentFrontmatterSchema, NameSchema, type AgentFrontmatter } from "@harness/shared";
import { ConfigError, mimiHome } from "./files";

export type Agent = AgentFrontmatter & { name: string; prompt: string; file: string; scope: "global" | "workspace" };

const dirs = (workspacePath: string) => [
  { dir: join(workspacePath, ".mimi", "agents"), scope: "workspace" as const },
  { dir: join(mimiHome(), "agents"), scope: "global" as const },
];

function parseAgent(file: string, name: string, scope: Agent["scope"]): Agent {
  const { frontmatter, body } = parseFrontmatter(readFileSync(file, "utf8"));
  const parsed = AgentFrontmatterSchema.safeParse(frontmatter);
  if (!parsed.success) {
    throw new ConfigError(file, parsed.error.issues.map((i) => `${i.path.join(".") || "(frontmatter)"}: ${i.message}`).join("; "));
  }
  return { ...parsed.data, name, prompt: body.trim(), file, scope };
}

/** A workspace agent replaces the global agent of the same name, whole. */
export function loadAgent(name: string, workspacePath: string): Agent | null {
  NameSchema.parse(name);
  for (const { dir, scope } of dirs(workspacePath)) {
    const file = join(dir, `${name}.md`);
    if (existsSync(file)) return parseAgent(file, name, scope);
  }
  return null;
}

export function listAgents(workspacePath: string): Agent[] {
  const byName = new Map<string, Agent>();
  for (const { dir, scope } of dirs(workspacePath)) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const name = f.slice(0, -3);
      if (!f.endsWith(".md") || byName.has(name) || !NameSchema.safeParse(name).success) continue;
      byName.set(name, parseAgent(join(dir, f), name, scope));
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The agent file with another model chain; the prompt and the other fields stay.
 * Fields are written as JSON, which is YAML. Without a file, a new agent.
 */
export function agentWithModel(text: string | null, model: string, fallback: string[]): string {
  const { frontmatter, body } = text ? parseFrontmatter(text) : { frontmatter: {}, body: "" };
  const fields: Record<string, unknown> = { ...(frontmatter as Record<string, unknown>), model, fallback: fallback.length ? fallback : undefined };
  if (!fallback.length) delete fields.fallback;
  const parsed = AgentFrontmatterSchema.safeParse(fields);
  if (!parsed.success) throw new ConfigError("agent", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const head = Object.entries(parsed.data).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${head.join("\n")}\n---\n${body.trim() ? `${body.trim()}\n` : ""}`;
}
