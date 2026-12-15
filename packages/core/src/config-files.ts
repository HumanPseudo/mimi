import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
// Not in the package's "exports"; see session.ts.
import { loadMcpConfig } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { AccountsFileSchema, AgentFrontmatterSchema, ChainFrontmatterSchema, NameSchema, RagConfigSchema, WorkspaceConfigSchema } from "@harness/shared";
import type { z } from "zod";
import { accountsPath, checkAccounts } from "./accounts";
import { ConfigError, mimiHome, writeFileAtomic } from "./files";
import { resolveMiddlewares } from "./middleware";

/**
 * The files the dashboard edits (D9). Each one is the same file the TUI and the
 * editor use: reads return a hash, writes need it (optimistic locking), and the
 * previous content is kept in a .history folder to undo from the web.
 */
export const CONFIG_FILE_KINDS = ["accounts", "agent", "chain", "workspace-config", "agents-md", "notes", "mcp", "skill", "rag"] as const;
export type ConfigFileKind = (typeof CONFIG_FILE_KINDS)[number];
export type ConfigFileRef = {
  kind: ConfigFileKind;
  /** Absolute workspace path, for every kind but accounts and global agents or steps. */
  workspace?: string;
  /** Agent name, or a skill's folder name. */
  name?: string;
  /** Agents: ~/.mimi/agents or .mimi/agents. Chains: ~/.mimi/chains or .mimi/chains. Skills: ~/.mimi/steps or .pi/skills. MCP: ~/.pi/agent/mcp.json or .pi/mcp.json. */
  scope?: "global" | "workspace";
};

/** The file changed since it was read: reload and retry. */
export class ConfigConflictError extends Error {
  constructor(readonly hash: string | null) {
    super("config_conflict");
  }
}

/** The content does not pass the file's schema; `detail` names the fields, not the path. */
export class ConfigInvalidError extends Error {
  constructor(readonly detail: string) {
    super("config_invalid");
  }
}

const MAX_BYTES = 1_000_000;
const KEEP_VERSIONS = 20;

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

function locate(ref: ConfigFileRef): { path: string; root: string; historyDir: string } {
  const global = { root: mimiHome(), historyDir: join(mimiHome(), ".history") };
  const ws = () => {
    if (!ref.workspace) throw new Error("workspace_required");
    return { root: ref.workspace, historyDir: join(ref.workspace, ".mimi", ".history") };
  };
  const name = () => NameSchema.parse(ref.name);
  switch (ref.kind) {
    case "accounts":
      return { ...global, path: accountsPath() };
    case "agent": {
      const at = ref.scope === "global" ? global : ws();
      return { ...at, path: join(at.root, ref.scope === "global" ? "agents" : ".mimi/agents", `${name()}.md`) };
    }
    case "chain": {
      const at = ref.scope === "global" ? global : ws();
      return { ...at, path: join(at.root, ref.scope === "global" ? "chains" : ".mimi/chains", `${name()}.md`) };
    }
    case "skill": {
      const at = ref.scope === "global" ? global : ws();
      return { ...at, path: join(at.root, ref.scope === "global" ? "steps" : ".pi/skills", name(), "SKILL.md") };
    }
    case "workspace-config":
      return { ...ws(), path: join(ws().root, ".mimi", "config.json") };
    case "agents-md":
      return { ...ws(), path: join(ws().root, "AGENTS.md") };
    case "notes":
      return { ...ws(), path: join(ws().root, ".mimi", "notes.md") };
    case "mcp":
      // Global: Pi's own file, the servers of every folder (history kept in ~/.mimi/.history).
      if (ref.scope === "global") return { root: getAgentDir(), historyDir: join(mimiHome(), ".history", "pi-agent"), path: join(getAgentDir(), "mcp.json") };
      return { ...ws(), path: join(ws().root, ".pi", "mcp.json") };
    case "rag":
      return { ...ws(), path: join(ws().root, ".mimi", "rag.json") };
    default:
      throw new Error(`config_kind_unknown:${(ref as ConfigFileRef).kind}`);
  }
}

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`).join("; ");

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new ConfigInvalidError(`JSON inválido: ${error instanceof Error ? error.message : error}`);
  }
}

function frontmatterOf(content: string): Record<string, unknown> {
  try {
    return parseFrontmatter<Record<string, unknown>>(content).frontmatter ?? {};
  } catch (error) {
    throw new ConfigInvalidError(`frontmatter inválido: ${error instanceof Error ? error.message : error}`);
  }
}

/** The same checks mimi and Pi apply when they load the file. */
async function validate(kind: ConfigFileKind, content: string, path: string) {
  if (kind === "accounts") {
    const parsed = AccountsFileSchema.safeParse(parseJson(content));
    if (!parsed.success) throw new ConfigInvalidError(issues(parsed.error));
    try {
      checkAccounts(parsed.data, path);
    } catch (error) {
      if (error instanceof ConfigError) throw new ConfigInvalidError(error.detail);
      throw error;
    }
  } else if (kind === "agent") {
    const parsed = AgentFrontmatterSchema.safeParse(frontmatterOf(content));
    if (!parsed.success) throw new ConfigInvalidError(issues(parsed.error));
  } else if (kind === "chain") {
    const parsed = ChainFrontmatterSchema.safeParse(frontmatterOf(content));
    if (!parsed.success) throw new ConfigInvalidError(issues(parsed.error));
  } else if (kind === "workspace-config") {
    const parsed = WorkspaceConfigSchema.safeParse(parseJson(content));
    if (!parsed.success) throw new ConfigInvalidError(issues(parsed.error));
    try {
      await resolveMiddlewares(parsed.data.middlewares ?? []);
    } catch (error) {
      throw new ConfigInvalidError(error instanceof Error ? error.message : String(error));
    }
  } else if (kind === "rag") {
    const parsed = RagConfigSchema.safeParse(parseJson(content));
    if (!parsed.success) throw new ConfigInvalidError(issues(parsed.error));
  } else if (kind === "skill") {
    const fm = frontmatterOf(content);
    if (typeof fm.description !== "string" || !fm.description.trim()) throw new ConfigInvalidError("description: requerido");
    if (fm.name !== undefined && !NameSchema.safeParse(fm.name).success) throw new ConfigInvalidError("name: minúsculas, números y guiones");
  } else if (kind === "mcp") {
    parseJson(content);
    // Pi's own loader, on a copy. A project file: overrides of global servers
    // resolve against the real global mcp.json. The global file: as Pi's agent dir.
    const tmp = mkdtempSync(join(tmpdir(), "mimi-mcp-"));
    const global = path === join(getAgentDir(), "mcp.json");
    try {
      const file = global ? join(tmp, "mcp.json") : join(tmp, ".pi", "mcp.json");
      if (!global) mkdirSync(join(tmp, ".pi"));
      writeFileSync(file, content);
      const errors = loadMcpConfig({ agentDir: global ? tmp : getAgentDir(), cwd: tmp, projectTrusted: !global }).errors.filter((e) => e.startsWith(file));
      if (errors.length) throw new ConfigInvalidError(errors.map((e) => e.slice(file.length + 2)).join("; "));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

export function readConfigFile(ref: ConfigFileRef): { exists: boolean; content: string; hash: string | null } {
  const { path } = locate(ref);
  if (!existsSync(path)) return { exists: false, content: "", hash: null };
  const content = readFileSync(path, "utf8");
  return { exists: true, content, hash: hashOf(content) };
}

const versionsDir = (ref: ConfigFileRef) => {
  const { path, root, historyDir } = locate(ref);
  return join(historyDir, relative(root, path).split(sep).join("%"));
};

function keepVersion(ref: ConfigFileRef, content: string) {
  const dir = versionsDir(ref);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, new Date().toISOString().replaceAll(":", "-")), content);
  const old = readdirSync(dir).sort().slice(0, -KEEP_VERSIONS);
  for (const f of old) rmSync(join(dir, f));
}

/**
 * Validates and writes. `expectedHash` is the hash the client read (null: the
 * file must not exist yet). The previous content becomes a version.
 */
export async function writeConfigFile(ref: ConfigFileRef, content: string, expectedHash: string | null): Promise<{ hash: string }> {
  if (Buffer.byteLength(content) > MAX_BYTES) throw new ConfigInvalidError("archivo demasiado grande");
  const { path } = locate(ref);
  await validate(ref.kind, content, path);
  const current = readConfigFile(ref);
  if (current.hash !== expectedHash) throw new ConfigConflictError(current.hash);
  if (current.exists) {
    if (current.content === content) return { hash: current.hash! };
    keepVersion(ref, current.content);
  }
  writeFileAtomic(path, content);
  return { hash: hashOf(content) };
}

/** Agents only: the file goes to its versions, so it can be restored. */
export function deleteConfigFile(ref: ConfigFileRef, expectedHash: string) {
  if (ref.kind !== "agent" && ref.kind !== "chain") throw new Error("config_delete_not_allowed");
  const { path } = locate(ref);
  const current = readConfigFile(ref);
  if (!current.exists || current.hash !== expectedHash) throw new ConfigConflictError(current.hash);
  keepVersion(ref, current.content);
  rmSync(path);
}

export function listConfigVersions(ref: ConfigFileRef): Array<{ id: string; bytes: number }> {
  const dir = versionsDir(ref);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .reverse()
    .map((id) => ({ id, bytes: statSync(join(dir, id)).size }));
}

export function readConfigVersion(ref: ConfigFileRef, id: string): string {
  if (!/^[0-9TZ.-]+$/.test(id)) throw new Error("version_not_found");
  const file = join(versionsDir(ref), id);
  if (!existsSync(file)) throw new Error("version_not_found");
  return readFileSync(file, "utf8");
}
