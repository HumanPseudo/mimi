import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import { parseFrontmatter, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { NameSchema, WorkspaceConfigSchema } from "@harness/shared";
import { mimiHome, readJsonFile } from "./files";
import { listLibrary } from "./skill-library";
import { finishRun, registerWorkspace, startRun, type History } from "./history";
import { redactText } from "./redact";
import type { Workspace } from "./workspace";

export type Skill = { name: string; description: string; dir: string; run?: string; scope: "workspace" | "steps" | "library" };

// Pi's skill format (SKILL.md). `metadata.run` names the script mimi runs
// without a model: `mimi run <skill> [args]`.
const roots = (ws: string) => [
  { dir: join(ws, ".pi", "skills"), scope: "workspace" as const },
  { dir: join(mimiHome(), "steps"), scope: "steps" as const },
];
const proposalsDir = (ws: string) => join(ws, ".mimi", "proposals");

function readSkill(dir: string, scope: Skill["scope"]): Skill | null {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return null;
  const { frontmatter } = parseFrontmatter<{ name?: string; description?: string; metadata?: Record<string, unknown> }>(readFileSync(file, "utf8"));
  const name = frontmatter.name ?? dir.split(sep).pop()!;
  const run = typeof frontmatter.metadata?.run === "string" ? frontmatter.metadata.run : undefined;
  return { name, description: frontmatter.description ?? "", dir, run, scope };
}

export function listSkills(ws: string): Skill[] {
  const out = new Map<string, Skill>();
  for (const { dir, scope } of roots(ws)) {
    if (!existsSync(dir)) continue;
    for (const d of readdirSync(dir)) {
      const skill = readSkill(join(dir, d), scope);
      if (skill && !out.has(skill.name)) out.set(skill.name, skill);
    }
  }
  // The library's skills this folder enabled (.mimi/config.json `skills`).
  // By the skill's name, not its folder: they can differ in a hand-made skill.
  const enabled = readJsonFile(join(ws, ".mimi", "config.json"), WorkspaceConfigSchema, {}).skills ?? [];
  if (enabled.length) {
    const library = new Map(listLibrary().map((s) => [s.name, s]));
    for (const name of enabled) {
      const lib = library.get(name);
      const skill = lib && readSkill(lib.dir, "library");
      if (skill && !out.has(name)) out.set(name, skill);
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const findSkill = (name: string, ws: string) => listSkills(ws).find((s) => s.name === name) ?? null;

/**
 * Runs a skill's script with no model (0 tokens) and records it as a run.
 * The script runs in the workspace folder; output streams to `onOutput`.
 */
export async function runSkill(opts: {
  db: History;
  workspace: Workspace;
  name: string;
  args: string[];
  source?: "cli" | "api";
  onOutput?: (chunk: string) => void;
  /** Called with the run id before the script starts. */
  onStart?: (runId: string) => void;
  /** Aborting kills the script; the run ends as cancelled. */
  signal?: AbortSignal;
}): Promise<{ runId: string; exitCode: number }> {
  const skill = findSkill(opts.name, opts.workspace.path);
  if (!skill) throw new Error(`skill_not_found:${opts.name}`);
  if (!skill.run) throw new Error(`skill_without_script:${opts.name}`);
  const script = normalize(join(skill.dir, skill.run));
  if (!script.startsWith(skill.dir + sep)) throw new Error("skill_script_outside_skill");
  if (!existsSync(script)) throw new Error(`skill_script_missing:${skill.run}`);

  const workspaceId = registerWorkspace(opts.db, opts.workspace);
  const runId = startRun(opts.db, {
    workspaceId,
    source: opts.source ?? "cli",
    title: `skill:${skill.name}`,
    input: opts.args.join(" "),
    metaJson: JSON.stringify({ skill: skill.name, script: skill.run, scope: skill.scope }),
  });
  opts.onStart?.(runId);
  let output = "";
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(script, opts.args, {
      cwd: opts.workspace.path,
      env: { ...process.env, MIMI_SKILL_DIR: skill.dir },
      // Only the terminal has a stdin to give.
      stdio: [opts.source === "api" ? "ignore" : "inherit", "pipe", "pipe"],
      // Its own process group, so cancelling also stops what the script started.
      detached: Boolean(opts.signal),
    });
    const kill = () => {
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {
        // already gone
      }
    };
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.on("exit", () => opts.signal?.removeEventListener("abort", kill));
    const onData = (b: Buffer) => {
      const text = b.toString("utf8");
      output = (output + text).slice(-20000);
      opts.onOutput?.(text);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e: NodeJS.ErrnoException) => {
      onData(Buffer.from(e.code === "EACCES" ? `mimi: ${skill.run} no es ejecutable (chmod +x)\n` : `mimi: ${e.message}\n`));
      resolve(126);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
  const status = opts.signal?.aborted ? "cancelled" : exitCode === 0 ? "done" : "failed";
  finishRun(opts.db, runId, { status, output: redactText(output), error: status === "failed" ? `exit ${exitCode}` : null });
  return { runId, exitCode };
}

export function listProposals(ws: string): Skill[] {
  const dir = proposalsDir(ws);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((d) => readSkill(join(dir, d), "workspace"))
    .filter((s): s is Skill => s !== null);
}

/** Moves a proposal into .pi/skills/, where Pi (and `mimi run`) finds it. */
export function approveProposal(ws: string, name: string) {
  const from = join(proposalsDir(ws), NameSchema.parse(name));
  const to = join(ws, ".pi", "skills", name);
  if (!existsSync(from)) throw new Error(`proposal_not_found:${name}`);
  if (existsSync(to)) throw new Error(`skill_exists:${name}`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}

export function rejectProposal(ws: string, name: string) {
  const dir = join(proposalsDir(ws), NameSchema.parse(name));
  if (!existsSync(dir)) throw new Error(`proposal_not_found:${name}`);
  rmSync(dir, { recursive: true });
}

/** Writes a proposal. Paths must stay inside the skill folder; scripts are made executable. */
export function writeProposal(
  ws: string,
  p: { name: string; description: string; instructions: string; run?: string; files?: Array<{ path: string; content: string }> },
): string {
  const name = NameSchema.parse(p.name);
  if (findSkill(name, ws)) throw new Error(`skill_exists:${name}`);
  const dir = join(proposalsDir(ws), name);
  // Validate everything before writing anything.
  const files = (p.files ?? []).map((f) => {
    const target = normalize(join(dir, f.path));
    if (!target.startsWith(dir + sep) || target === join(dir, "SKILL.md")) throw new Error(`proposal_path_invalid:${f.path}`);
    return { ...f, target };
  });
  if (p.run && !files.some((f) => f.target === normalize(join(dir, p.run!)))) throw new Error(`proposal_run_missing:${p.run}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const fm = [`name: ${name}`, `description: ${JSON.stringify(p.description)}`, ...(p.run ? ["metadata:", `  run: ${JSON.stringify(p.run)}`] : [])];
  writeFileSync(join(dir, "SKILL.md"), `---\n${fm.join("\n")}\n---\n${p.instructions.trim()}\n`);
  for (const f of files) {
    mkdirSync(dirname(f.target), { recursive: true });
    writeFileSync(f.target, f.content, { mode: f.path === p.run || f.content.startsWith("#!") ? 0o755 : 0o644 });
  }
  return dir;
}

/**
 * The `propose_skill` tool. The agent proposes; the user decides: in the TUI
 * right away, otherwise later with `mimi skill approve <name>`.
 */
export function proposeSkillExtension(): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "propose_skill",
      label: "Propose skill",
      description:
        "Propose saving a repeatable task as a project skill (SKILL.md plus an optional script), so next time it runs without a model. " +
        "Use it when you solved something the user will likely repeat. The user approves it before it is saved to .pi/skills/.",
      parameters: Type.Object({
        name: Type.String({ description: "lowercase-with-hyphens" }),
        description: Type.String({ description: "What it does and when to use it" }),
        instructions: Type.String({ description: "Body of SKILL.md" }),
        run: Type.Optional(Type.String({ description: "Script path inside the skill, e.g. scripts/run.sh; `mimi run <name>` executes it" })),
        files: Type.Optional(Type.Array(Type.Object({ path: Type.String(), content: Type.String() }))),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
        try {
          writeProposal(ctx.cwd, params);
        } catch (error) {
          return { ...text(`No se pudo proponer: ${error instanceof Error ? error.message : error}`), isError: true };
        }
        if (ctx.hasUI && (await ctx.ui.confirm(`¿Guardar la skill ${params.name}?`, `${params.description}\nSe guardará en .pi/skills/${params.name}/`))) {
          approveProposal(ctx.cwd, params.name);
          return text(`Skill ${params.name} guardada en .pi/skills/${params.name}/.${params.run ? ` Se ejecuta con: mimi run ${params.name}` : ""}`);
        }
        return text(`Propuesta guardada en .mimi/proposals/${params.name}/. El usuario puede aprobarla con: mimi skill approve ${params.name}`);
      },
    });
  };
}
