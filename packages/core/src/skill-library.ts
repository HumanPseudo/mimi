import { cpSync, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { loadSkillsFromDir, parseFrontmatter, type LoadSkillsResult } from "@earendil-works/pi-coding-agent";
import { NameSchema } from "@harness/shared";
import { readConfigFile, writeConfigFile } from "./config-files";
import { mimiHome } from "./files";

/**
 * The skill library: ~/.mimi/skills/<name>/SKILL.md, one copy for every
 * workspace. A workspace uses only the ones it enables (`skills` in
 * .mimi/config.json); the rest never reach its prompt.
 */
export const libraryDir = () => join(mimiHome(), "skills");

export type LibrarySkill = { name: string; description: string; dir: string };

function readLibrarySkill(dir: string): LibrarySkill | null {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return null;
  try {
    const { frontmatter } = parseFrontmatter<{ name?: string; description?: string }>(readFileSync(file, "utf8"));
    return { name: frontmatter.name ?? basename(dir), description: String(frontmatter.description ?? "").trim(), dir };
  } catch {
    return null;
  }
}

export function listLibrary(): LibrarySkill[] {
  const root = libraryDir();
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((d) => readLibrarySkill(join(root, d)))
    .filter((s): s is LibrarySkill => s !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Where the other agents keep their skills. Plugin skills are left out: they depend on their harness. */
export const IMPORT_SOURCES = () => [
  join(homedir(), ".claude", "skills"),
  join(homedir(), ".config", "opencode", "skills"),
  join(homedir(), ".agents", "skills"),
];

/**
 * Copies every skill of `sources` into the library (symlinks resolved). A skill
 * already in the library is kept: re-importing never overwrites your edits.
 */
export function importSkills(sources = IMPORT_SOURCES()): { added: string[]; kept: string[]; skipped: string[] } {
  const out = { added: [] as string[], kept: [] as string[], skipped: [] as string[] };
  const seen = new Set<string>();
  for (const src of sources) {
    if (!existsSync(src)) continue;
    for (const entry of readdirSync(src)) {
      if (entry.startsWith(".")) continue;
      let dir: string;
      try {
        dir = realpathSync(join(src, entry));
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue; // broken link
      }
      const skill = readLibrarySkill(dir);
      if (!skill) continue; // not a skill (e.g. Claude's learned/ or synced/)
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      if (!NameSchema.safeParse(skill.name).success || !skill.description) {
        out.skipped.push(skill.name);
        continue;
      }
      const to = join(libraryDir(), skill.name);
      if (existsSync(to)) {
        out.kept.push(skill.name);
        continue;
      }
      cpSync(dir, to, { recursive: true, dereference: true });
      out.added.push(skill.name);
    }
  }
  return out;
}

/**
 * Rewrites `skills` of .mimi/config.json through writeConfigFile, like the
 * dashboard: validated, previous content kept in .history, and a concurrent
 * edit is a conflict instead of being lost.
 */
async function setWorkspaceSkills(ws: string, change: (names: string[]) => string[]): Promise<string[]> {
  const ref = { kind: "workspace-config" as const, workspace: ws };
  const current = readConfigFile(ref);
  const raw: Record<string, unknown> = current.exists ? JSON.parse(current.content) : {};
  const next = [...new Set(change(Array.isArray(raw.skills) ? (raw.skills as string[]) : []))].sort();
  if (next.length) raw.skills = next;
  else delete raw.skills;
  await writeConfigFile(ref, `${JSON.stringify(raw, null, 2)}\n`, current.hash);
  return next;
}

/** Turns library skills on in this workspace: listed in .mimi/config.json `skills`, nothing is copied. */
export async function enableSkills(ws: string, names: string[]): Promise<string[]> {
  const library = new Set(listLibrary().map((s) => s.name));
  const missing = names.filter((n) => !library.has(n));
  if (missing.length) throw new Error(`skill_not_in_library:${missing.join(",")}`);
  return setWorkspaceSkills(ws, (cur) => [...cur, ...names]);
}

export const disableSkills = (ws: string, names: string[]) => setWorkspaceSkills(ws, (cur) => cur.filter((n) => !names.includes(n)));

/**
 * The Pi skills of the library that the workspace enabled, with Pi's
 * diagnostics (a broken frontmatter is reported, not dropped). Unknown names are ignored.
 */
export function enabledLibrarySkills(names: string[] | undefined): LoadSkillsResult {
  const out: LoadSkillsResult = { skills: [], diagnostics: [] };
  if (!names?.length) return out;
  const byName = new Map(listLibrary().map((s) => [s.name, s]));
  for (const n of names) {
    const s = byName.get(n);
    if (!s) continue;
    const r = loadSkillsFromDir({ dir: s.dir, source: "mimi-library" });
    out.skills.push(...r.skills);
    out.diagnostics.push(...r.diagnostics);
  }
  return out;
}
