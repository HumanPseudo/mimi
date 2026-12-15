import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { AgentFrontmatterSchema, NameSchema, type AgentFrontmatter, type ROLES, type WorkspaceConfig } from "@harness/shared";

export type Role = (typeof ROLES)[number];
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
 * The agent that fills a role: the workspace's `roles` first, then an agent named
 * like the role, then the legacy names (`reviewer` was the /init reviewer).
 */
export function roleAgent(role: Role, workspacePath: string, roles: WorkspaceConfig["roles"] = {}, legacy: string[] = []): Agent | null {
  const named = roles?.[role];
  if (named) return loadAgent(named, workspacePath);
  for (const name of [role, ...legacy]) {
    const agent = loadAgent(name, workspacePath);
    if (agent) return agent;
  }
  return null;
}

/**
 * The agent's contract, appended to its system prompt: what it gets, what its
 * final answer must hold, and who it may delegate to (with their contracts).
 */
export function agentContract(agent: Agent, peers: Agent[] = []): string {
  const parts: string[] = [];
  if (agent.receives) parts.push(`## Input\n${agent.receives}`);
  if (agent.returns) parts.push(`## Final answer\nEnd your work with a final answer that contains: ${agent.returns}\nWhoever asked reads only that answer.`);
  if (peers.length) {
    parts.push(
      "## Delegating\nYou can hand a self-contained task to another agent with the `delegate` tool. It starts with no memory of this conversation: " +
        "put in the task everything it needs (paths, scope, what you expect back). Its answer comes back to you; check it before relying on it.\n" +
        peers.map((p) => `- ${p.name}: ${p.description ?? "(sin descripción)"}${p.returns ? `. Returns: ${p.returns}` : ""}`).join("\n"),
    );
  }
  return parts.join("\n\n");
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
