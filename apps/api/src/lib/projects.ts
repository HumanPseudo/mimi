import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

export type ProjectConfig = {
  /** Only providers of kind "local" may serve runs for this project. */
  localOnly?: boolean;
  defaultTaskScope?: string;
  agentId?: string;
};

export type Project = { name: string; path: string; config: ProjectConfig };

/**
 * A project is a folder directly under MIMI_PROJECTS_ROOT. The name is a single
 * path segment, so `..` and `/` cannot leave the root. Symlinks placed inside
 * the root by its owner are followed on purpose (projects living elsewhere).
 * This is organisation, not isolation: host tools can still leave the folder.
 */
export function resolveProject(name: string, root = process.env.MIMI_PROJECTS_ROOT): Project {
  if (!root) throw new Error("projects_root_not_configured");
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) || name.length > 100) throw new Error("project_invalid");

  const candidate = join(root, name);
  if (!existsSync(candidate)) throw new Error("project_not_found");
  const path = realpathSync(candidate);
  if (!statSync(path).isDirectory()) throw new Error("project_not_found");

  return { name, path, config: readConfig(path) };
}

function readConfig(projectPath: string): ProjectConfig {
  const file = join(projectPath, ".mimi", "config.json");
  if (!existsSync(file)) return {};

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("project_config_invalid");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("project_config_invalid");

  const c = raw as Record<string, unknown>;
  const optional = (key: string, type: "boolean" | "string") => {
    if (c[key] === undefined) return undefined;
    if (typeof c[key] !== type || (type === "string" && !(c[key] as string).trim())) {
      throw new Error("project_config_invalid");
    }
    return type === "string" ? (c[key] as string).trim() : c[key];
  };

  return {
    localOnly: optional("localOnly", "boolean") as boolean | undefined,
    defaultTaskScope: optional("defaultTaskScope", "string") as string | undefined,
    agentId: optional("agentId", "string") as string | undefined,
  };
}

/** Appended to the role prompt so the agent keeps its notes out of AGENTS.md. */
export const PROJECT_NOTES_INSTRUCTION = `
You are working inside a project folder. AGENTS.md is written by the user: never edit it.
Write anything worth remembering for later runs (findings, decisions, open questions) to
.mimi/notes.md in the project, appending dated entries. The user reviews those notes and
promotes what is useful into AGENTS.md.`;
