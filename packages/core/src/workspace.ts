import { realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { WorkspaceConfigSchema, type WorkspaceConfig } from "@harness/shared";
import { readJsonFile } from "./files";

export type Workspace = { path: string; name: string; config: WorkspaceConfig };

/** A workspace is a folder (D1); its settings live in <folder>/.mimi/config.json. */
export function loadWorkspace(dir: string): Workspace {
  const path = realpathSync(dir);
  if (!statSync(path).isDirectory()) throw new Error("workspace_not_directory");
  return { path, name: basename(path), config: readJsonFile(join(path, ".mimi", "config.json"), WorkspaceConfigSchema, {}) };
}

/** Appended to the agent prompt so the agent keeps its notes out of AGENTS.md. */
export const NOTES_INSTRUCTION = `
You are working inside a project folder. AGENTS.md is written by the user: never edit it.
Write anything worth remembering for later runs (findings, decisions, open questions) to
.mimi/notes.md in the project, appending dated entries. The user reviews those notes and
promotes what is useful into AGENTS.md.`;
