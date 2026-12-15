import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { loadWorkspace } from "../workspace";

/**
 * What a folder is, from the folder alone: no model, no tokens. The first step
 * of the context protocol (plan: "Contexto de una carpeta") and its input.
 * File contents are read only for manifests and Reaper projects; files that
 * look sensitive or personal are listed by name and never opened.
 */
export type Inventory = {
  path: string;
  name: string;
  /** empty: nothing but .git; code: files and no AI context; context: AGENTS.md or CLAUDE.md here. */
  state: "empty" | "code" | "context";
  kind: { template: "lab" | "dev" | "audio" | null; why: string };
  git: { repo: boolean; branch?: string; remotes: string[]; lastCommit?: string; commits?: number; mine?: boolean };
  /** Who wrote it: the user's own work, someone else's (a clone, a course), or unknown. */
  origin: "own" | "third-party" | "unknown";
  files: { total: number; truncated: boolean; byExt: Record<string, number>; topDirs: string[]; large: Array<{ path: string; bytes: number }> };
  manifests: Array<{ path: string; type: string; commands: Record<string, string> }>;
  /** AI context files in this folder (AGENTS.md, CLAUDE.md, .cursorrules…). */
  context: Array<{ path: string; tool: string }>;
  /** The one context file Pi loads here (first of AGENTS.override.md, AGENTS.md, CLAUDE.md), or null. */
  loaded: string | null;
  /** AGENTS.md / CLAUDE.md of the folders above: Pi loads them too. */
  inherited: string[];
  docs: string[];
  /** Names only: keys, .env, certificates. */
  sensitive: string[];
  /** Names only: identity documents, payments, CVs, photos of people. */
  /** Files, or whole folders ("folder/"), that hold personal documents. */
  personal: string[];
  excluded: string[];
  audio: Array<RppSummary>;
  nameMeta: { key?: string; bpm?: number; tuningHz?: number } | null;
  ragSources: string[];
};

export type RppSummary = {
  path: string;
  tempo?: number;
  timeSignature?: string;
  sampleRate?: number;
  lengthSec?: number;
  items: number;
  tracks: Array<{ name: string; fx: string[]; items: number }>;
};

const MAX_FILES = 5000;
const SKIP_DIRS = new Set(["node_modules", ".git", ".mimi", "__pycache__", ".venv", "venv", "dist", "build", "target", ".next", "peaks"]);

const CONTEXT_FILES: Record<string, string> = {
  "AGENTS.md": "agents",
  "AGENTS.override.md": "agents",
  "CLAUDE.md": "claude",
  ".cursorrules": "cursor",
  "GEMINI.md": "gemini",
  ".github/copilot-instructions.md": "copilot",
  ".windsurfrules": "windsurf",
};

const SENSITIVE = [
  /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]+)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ovpn|kdbx)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /(^|\/)(credentials|service-account|secrets?)[^/]*\.(json|ya?ml|toml)$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|htpasswd)$/,
];
const PERSONAL_NAME = /(^|[\s_\-./])(cc|cedula|c[ée]dula|dni|pasaporte|passport|cv|curriculum|resume|acta|diploma|certificad|recibo|comprobante|pago|matr[ií]cula|factura|invoice|n[óo]mina|payslip|extracto|banco|bank|electoral|licencia|pic-face|selfie|foto-?carnet)/i;
const PERSONAL_EXT = /\.(pdf|jpe?g|png|heic|webp|docx?|odt)$/i;

const isSensitive = (rel: string) => SENSITIVE.some((r) => r.test(rel));
const isPersonal = (rel: string) => PERSONAL_EXT.test(rel) && PERSONAL_NAME.test(basename(rel).replace(/\.[^.]+$/, ""));

/**
 * Personal documents by name (ID, CV, receipts…). A folder where they are at
 * least half of the files is personal as a whole ("folder/"): its photos and
 * scans with plain names go with it.
 */
export function personalPaths(files: string[]): string[] {
  const byDir = new Map<string, string[]>();
  for (const f of files) byDir.set(dirname(f), [...(byDir.get(dirname(f)) ?? []), f]);
  const out: string[] = [];
  for (const [dir, list] of byDir) {
    const hits = list.filter(isPersonal);
    if (dir !== "." && hits.length >= 2 && hits.length * 2 >= list.length) out.push(`${dir}/`);
    else out.push(...hits);
  }
  return out.sort();
}

/** What a lab microVM may get of the folder, at most this much. */
const SHARE_MAX_BYTES = 200 * 1024 * 1024;
const SHARE_MAX_FILE = 50 * 1024 * 1024;

/**
 * The files copied into a lab microVM: what the folder holds (git-aware), minus
 * `exclude`, sensitive and personal files, links and anything past the limits.
 */
export function shareableFiles(ws: string, exclude: string[] = []): { paths: string[]; bytes: number; left: string[]; truncated: boolean } {
  const repo = existsSync(join(ws, ".git")) && git(ws, "rev-parse", "--is-inside-work-tree") === "true";
  const listed = listFiles(ws, repo);
  const all = listed.files.filter((f) => !isExcluded(f, exclude));
  const sensitive = all.filter(isSensitive);
  const personal = personalPaths(all.filter((f) => !isSensitive(f)));
  const left = [...sensitive, ...personal];
  const paths: string[] = [];
  let bytes = 0;
  let truncated = listed.truncated;
  for (const f of all) {
    if (isExcluded(f, left)) continue;
    const st = lstatSync(join(ws, f), { throwIfNoEntry: false });
    if (!st?.isFile()) continue;
    if (st.size > SHARE_MAX_FILE || bytes + st.size > SHARE_MAX_BYTES) {
      truncated = true;
      continue;
    }
    paths.push(f);
    bytes += st.size;
  }
  return { paths, bytes, left, truncated };
}

/** A path or glob of `exclude`: "docs/private/" (a folder), "*.pdf" (a glob) or an exact path. */
export function isExcluded(rel: string, patterns: string[] = []): boolean {
  return patterns.some((p) => {
    const clean = p.replace(/^\.\//, "");
    if (clean.endsWith("/")) return rel === clean.slice(0, -1) || rel.startsWith(clean);
    if (/[*?[{]/.test(clean)) return new Bun.Glob(clean).match(rel);
    return rel === clean || rel.startsWith(`${clean}/`);
  });
}

function git(cwd: string, ...args: string[]): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

function listFiles(ws: string, repo: boolean): { files: string[]; truncated: boolean } {
  if (repo) {
    // Tracked and untracked-but-not-ignored: what .gitignore says is part of the project.
    const out = git(ws, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
    if (out !== null) {
      const files = out.split("\0").filter(Boolean).filter((f) => !f.split("/").some((part) => SKIP_DIRS.has(part)));
      return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES };
    }
  }
  // Breadth first: with a big subtree, the cap cuts deep files, never a shallow folder.
  const files: string[] = [];
  const queue = [ws];
  while (queue.length && files.length < MAX_FILES) {
    const dir = queue.shift()!;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= MAX_FILES) break;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) queue.push(join(dir, e.name));
      } else if (e.isFile() || e.isSymbolicLink()) files.push(relative(ws, join(dir, e.name)).split(sep).join("/"));
    }
  }
  return { files, truncated: files.length >= MAX_FILES };
}

const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Commands a manifest declares (test, build, lint…), never run here. */
function manifestOf(ws: string, rel: string): Inventory["manifests"][number] | null {
  const file = join(ws, rel);
  const name = basename(rel);
  const dir = dirname(rel) === "." ? "" : `cd ${dirname(rel)} && `;
  if (name === "package.json") {
    const pkg = readJson(file);
    const runner = existsSync(join(dirname(file), "bun.lock")) || existsSync(join(dirname(file), "bun.lockb")) ? "bun run" : existsSync(join(dirname(file), "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(dirname(file), "yarn.lock")) ? "yarn" : "npm run";
    const commands = Object.fromEntries(Object.keys(pkg?.scripts ?? {}).map((s) => [s, `${dir}${runner} ${s}`]));
    return { path: rel, type: "node", commands };
  }
  if (name === "Makefile" || name === "makefile") {
    const targets = [...readFileSync(file, "utf8").matchAll(/^([A-Za-z0-9][\w.-]*):(?!=)/gm)].map((m) => m[1]).filter((t) => t !== ".PHONY");
    return { path: rel, type: "make", commands: Object.fromEntries(targets.map((t) => [t, `${dir}make ${t}`])) };
  }
  if (name === "pyproject.toml") {
    const text = readFileSync(file, "utf8");
    const commands: Record<string, string> = {};
    if (/\[tool\.pytest|pytest/.test(text)) commands.test = `${dir}${/\[tool\.poetry/.test(text) ? "poetry run " : existsSync(join(dirname(file), "uv.lock")) ? "uv run " : ""}pytest`;
    return { path: rel, type: "python", commands };
  }
  if (name === "requirements.txt") return { path: rel, type: "python", commands: {} };
  if (name === "go.mod") return { path: rel, type: "go", commands: { test: `${dir}go test ./...`, build: `${dir}go build ./...` } };
  if (name === "Cargo.toml") return { path: rel, type: "rust", commands: { test: `${dir}cargo test`, build: `${dir}cargo build` } };
  if (name === "Gemfile") return { path: rel, type: "ruby", commands: existsSync(join(dirname(file), "Rakefile")) ? { test: `${dir}bundle exec rake` } : {} };
  if (name.endsWith(".csproj") || name.endsWith(".sln")) return { path: rel, type: "dotnet", commands: { build: `${dir}dotnet build`, test: `${dir}dotnet test` } };
  if (name === "pom.xml") return { path: rel, type: "java", commands: { test: `${dir}mvn test`, build: `${dir}mvn package` } };
  if (name === "build.gradle" || name === "build.gradle.kts") return { path: rel, type: "java", commands: { test: `${dir}./gradlew test`, build: `${dir}./gradlew build` } };
  if (name === "composer.json") {
    const c = readJson(file);
    return { path: rel, type: "php", commands: Object.fromEntries(Object.keys(c?.scripts ?? {}).map((s) => [s, `${dir}composer run ${s}`])) };
  }
  if (name === "CMakeLists.txt") return { path: rel, type: "cmake", commands: { build: `${dir}cmake -B build && cmake --build build` } };
  if (name === "Dockerfile" || /^(docker-)?compose\.ya?ml$/.test(name)) return { path: rel, type: "docker", commands: {} };
  return null;
}
const MANIFEST = /(^|\/)(package\.json|Makefile|makefile|pyproject\.toml|requirements\.txt|go\.mod|Cargo\.toml|Gemfile|[^/]+\.csproj|[^/]+\.sln|pom\.xml|build\.gradle(\.kts)?|composer\.json|CMakeLists\.txt|Dockerfile|(docker-)?compose\.ya?ml)$/;

/** Tempo, tracks, FX and items of a Reaper project: the .RPP is text. */
export function summarizeRpp(text: string, path: string): RppSummary {
  const out: RppSummary = { path, items: 0, tracks: [] };
  const stack: string[] = [];
  let track: RppSummary["tracks"][number] | null = null;
  let end = 0;
  let itemPos = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("<")) {
      const tag = line.slice(1).split(/\s/)[0];
      stack.push(tag);
      if (tag === "TRACK") out.tracks.push((track = { name: "", fx: [], items: 0 }));
      else if (tag === "ITEM") {
        out.items += 1;
        if (track) track.items += 1;
        itemPos = 0;
      } else if (track && /^(VST3?|JS|AU|CLAP|LV2|DX)$/.test(tag)) {
        const name = line.match(/^<\S+\s+"([^"]+)"/)?.[1] ?? line.match(/^<\S+\s+(\S+)/)?.[1];
        if (name) track.fx.push(name.replace(/^(VST3?i?|JS|AU|CLAPi?|LV2):\s*/, ""));
      }
      continue;
    }
    if (line === ">") {
      if (stack.pop() === "TRACK") track = null;
      continue;
    }
    const top = stack.at(-1);
    if (top === "REAPER_PROJECT") {
      const tempo = line.match(/^TEMPO\s+([\d.]+)\s+(\d+)\s+(\d+)/);
      if (tempo) {
        out.tempo = Number(tempo[1]);
        out.timeSignature = `${tempo[2]}/${tempo[3]}`;
      }
      const sr = line.match(/^SAMPLERATE\s+(\d+)/);
      if (sr) out.sampleRate = Number(sr[1]);
    } else if (top === "TRACK" && track && line.startsWith("NAME ")) {
      track.name = line.slice(5).replace(/^"(.*)"$/, "$1");
    } else if (top === "ITEM") {
      const pos = line.match(/^POSITION\s+([\d.]+)/);
      if (pos) itemPos = Number(pos[1]);
      const len = line.match(/^LENGTH\s+([\d.]+)/);
      if (len) end = Math.max(end, itemPos + Number(len[1]));
    }
  }
  if (end) out.lengthSec = Math.round(end);
  return out;
}

/** "Song-F minor-97bpm-440hz" → key, bpm, tuning. */
export function nameMeta(name: string): Inventory["nameMeta"] {
  const key = name.match(/([A-G][#b♯♭]?\s*(?:major|minor|maj|min|mayor|menor))/i)?.[1];
  const bpm = name.match(/(\d{2,3})\s*bpm/i)?.[1];
  const hz = name.match(/(\d{3})\s*hz/i)?.[1];
  return key || bpm || hz ? { ...(key ? { key } : {}), ...(bpm ? { bpm: Number(bpm) } : {}), ...(hz ? { tuningHz: Number(hz) } : {}) } : null;
}

const LAB_NAME = /(cve|pentest|ctf|exploit|hardening|forensic|intrusi[oó]n|jacking|red.?team|malware|cybersec|ciberseg)/i;

function kindOf(inv: Omit<Inventory, "kind">, files: string[]): Inventory["kind"] {
  if (inv.audio.length) return { template: "audio", why: `proyecto de Reaper (${inv.audio[0].path})` };
  const labDir = files.find((f) => /^(evidencias|evidence|exploits?|loot)\//i.test(f) || /(^|\/)steps\.tsv$/.test(f));
  if (labDir) return { template: "lab", why: `${labDir.split("/")[0]}/ en la carpeta` };
  if (LAB_NAME.test(inv.path)) return { template: "lab", why: `la ruta parece de seguridad (${inv.path.match(LAB_NAME)![0]})` };
  if (inv.manifests.some((m) => m.type !== "docker")) return { template: "dev", why: `manifiesto ${inv.manifests.find((m) => m.type !== "docker")!.path}` };
  if (Object.keys(inv.files.byExt).some((e) => ["ts", "js", "py", "rb", "go", "rs", "java", "c", "cpp", "cs", "php", "sh"].includes(e))) return { template: "dev", why: "código fuente sin manifiesto" };
  return { template: null, why: "sin señales claras" };
}

// Pi reads one context file per folder, the first of these that exists.
const PI_CONTEXT = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
export const loadedContextFile = (dir: string) => PI_CONTEXT.find((f) => existsSync(join(dir, f))) ?? null;

/** The context file Pi loads in each folder above, up to the home folder. */
function inheritedContext(ws: string): string[] {
  const found: string[] = [];
  const home = process.env.HOME ?? "/";
  for (let dir = dirname(ws); dir !== dirname(dir) && dir.length >= home.length; dir = dirname(dir)) {
    const f = loadedContextFile(dir);
    if (f) found.push(join(dir, f));
  }
  return found;
}

export function buildInventory(ws: string): Inventory {
  const config = existsSync(join(ws, ".mimi", "config.json")) ? loadWorkspace(ws).config : {};
  const exclude = config.exclude ?? [];
  const repo = existsSync(join(ws, ".git")) && git(ws, "rev-parse", "--is-inside-work-tree") === "true";
  const listed = listFiles(ws, repo);
  const excluded = listed.files.filter((f) => isExcluded(f, exclude));
  const all = listed.files.filter((f) => !isExcluded(f, exclude));

  const gitInfo: Inventory["git"] = { repo, remotes: [] };
  let origin: Inventory["origin"] = "unknown";
  if (repo) {
    gitInfo.branch = git(ws, "branch", "--show-current") ?? undefined;
    gitInfo.remotes = (git(ws, "remote", "-v") ?? "").split("\n").filter((l) => l.endsWith("(fetch)")).map((l) => l.split(/\s+/)[1]);
    gitInfo.lastCommit = git(ws, "log", "-1", "--format=%cI") ?? undefined;
    gitInfo.commits = Number(git(ws, "rev-list", "--count", "HEAD") ?? 0) || 0;
    // Own work: some commit by this machine's git identity. Read locally; it never leaves the machine.
    const me = git(ws, "config", "user.email");
    const mine = me ? Number(git(ws, "rev-list", "--count", `--author=${me}`, "HEAD") ?? 0) : 0;
    gitInfo.mine = mine > 0;
    origin = gitInfo.commits === 0 ? "unknown" : mine > 0 ? "own" : "third-party";
  }

  const byExt: Record<string, number> = {};
  const large: Array<{ path: string; bytes: number }> = [];
  const topDirs = new Set<string>();
  for (const f of all) {
    const ext = extname(f).slice(1).toLowerCase() || "(sin)";
    byExt[ext] = (byExt[ext] ?? 0) + 1;
    if (f.includes("/")) topDirs.add(f.split("/")[0]);
    try {
      const bytes = statSync(join(ws, f)).size;
      if (bytes > 5_000_000) large.push({ path: f, bytes });
    } catch {}
  }
  large.sort((a, b) => b.bytes - a.bytes);

  const sensitive = all.filter(isSensitive);
  const personal = personalPaths(all.filter((f) => !isSensitive(f)));
  const readable = all.filter((f) => !isExcluded(f, [...sensitive, ...personal]));

  const manifests = readable.filter((f) => MANIFEST.test(f) && f.split("/").length <= 3).map((f) => manifestOf(ws, f)).filter((m): m is NonNullable<typeof m> => m !== null);
  const context = Object.entries(CONTEXT_FILES).filter(([f]) => existsSync(join(ws, f))).map(([path, tool]) => ({ path, tool }));
  const audio = readable.filter((f) => /\.rpp$/i.test(f) && !f.includes("/Backups/") && !/\.rpp-bak$/i.test(f)).slice(0, 5).map((f) => summarizeRpp(readFileSync(join(ws, f), "utf8"), f));
  const contextNames = new Set(Object.keys(CONTEXT_FILES));
  const docs = readable.filter((f) => /\.(md|markdown|txt|pdf|rst)$/i.test(f) && !contextNames.has(f) && !/(^|\/)(CHANGELOG|LICENSE|CODE_OF_CONDUCT)/i.test(f));

  // RAG sources: the folders that hold documents, by extension, minus what must not be read.
  const globs = new Set<string>();
  for (const d of docs) {
    const top = d.includes("/") ? `${d.split("/")[0]}/**/` : "";
    globs.add(`${top}*.${extname(d).slice(1).toLowerCase()}`);
  }
  const ragSources = globs.size ? [...globs].sort().concat([...exclude.map((e) => `!${e.endsWith("/") ? `${e}**` : e}`)]) : [];

  const nonEmpty = all.filter((f) => !f.startsWith(".git/"));
  const loaded = loadedContextFile(ws);
  const state: Inventory["state"] = loaded ? "context" : nonEmpty.length === 0 ? "empty" : "code";
  const base = {
    path: ws,
    name: basename(ws),
    state,
    git: gitInfo,
    origin,
    files: { total: all.length, truncated: listed.truncated, byExt, topDirs: [...topDirs].sort(), large: large.slice(0, 10) },
    manifests,
    context,
    loaded,
    inherited: inheritedContext(ws),
    docs: docs.slice(0, 200),
    sensitive,
    personal,
    excluded,
    audio,
    nameMeta: nameMeta(basename(ws)),
    ragSources,
  };
  return { ...base, kind: kindOf(base, all) };
}
