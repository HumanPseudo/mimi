import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { applySeed, chainShape, listChains, loadChain, missingAgents, planSeed, runChain, SessionError, type ApprovalRequest, type ReviewDecision, type ReviewRequest } from "@harness/core";
import { askPassphrase, confirm } from "./ask";

const fail = (msg: string): never => {
  console.error(`mimi: ${msg}`);
  process.exit(1);
};

export function chains(cwd: string) {
  const invalid: string[] = [];
  const all = listChains(cwd, (c) => invalid.push(`${c.name.padEnd(12)} ${c.scope.padEnd(9)} (no se puede leer: ${c.error})`));
  for (const line of invalid) console.log(line);
  if (!all.length) return invalid.length ? undefined : console.log("Sin cadenas. Crea las de partida con: mimi agents seed");
  for (const c of all) {
    const missing = missingAgents(c, cwd);
    console.log(`${c.name.padEnd(12)} ${c.scope.padEnd(9)} ${chainShape(c)}${missing.length ? `  (faltan: ${missing.join(", ")})` : ""}`);
    if (c.description) console.log(`${"".padEnd(22)} ${c.description}`);
  }
}

/** In the terminal, a step's tool call that needs approval asks here (Pi's TUI is not open). */
async function approveInTerminal(req: ApprovalRequest): Promise<boolean> {
  const args = JSON.stringify(req.input ?? {});
  return confirm(`\nmimi: ${req.toolName} ${args.length > 400 ? `${args.slice(0, 400)}…` : args}\n(${req.reason}) ¿Aprobar?`);
}

/** One line from the terminal; Ctrl+C answers "x" (cancel). */
async function question(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const cancel = new Promise<string>((r) => rl.once("SIGINT", () => r("x")));
  const answer = await Promise.race([rl.question(q), cancel]);
  rl.close();
  return answer.trim();
}

/** The answer in $VISUAL / $EDITOR (nano without them); what is saved goes on. */
function editInEditor(text: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), "mimi-review-"));
  const file = join(dir, "respuesta.md");
  try {
    writeFileSync(file, text);
    const editor = process.env.VISUAL || process.env.EDITOR || "nano";
    const r = spawnSync(`${editor} "${file}"`, { shell: true, stdio: "inherit" });
    if (r.status !== 0) return null;
    return readFileSync(file, "utf8").trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A pause in the terminal: the answer was already printed; continue, edit, ask for changes or cancel. */
async function reviewInTerminal(req: ReviewRequest): Promise<ReviewDecision> {
  const to = req.nextAgent ? `pasa a ${req.nextAgent}` : "sigue";
  for (;;) {
    const a = (await question(`\n⏸  Revisa la respuesta de ${req.agent} (paso ${req.index + 1}/${req.total}), luego ${to}.\n   [c] continuar · [e] editar · [p] pedir cambios · [x] cancelar: `)).toLowerCase();
    if (a === "c" || a === "") return { action: "continue" };
    if (a === "x") return { action: "cancel" };
    if (a === "e") {
      const output = editInEditor(req.answer.output);
      if (output === null) console.error("mimi: el editor terminó con error; no se cambió nada");
      else if (!output) console.error("mimi: la respuesta quedó vacía; no se cambió nada");
      else return { action: "edit", output };
    }
    if (a === "p") {
      const feedback = await question("   ¿Qué debe cambiar? ");
      if (feedback && feedback !== "x") return { action: "redo", feedback };
    }
  }
}

/**
 * `mimi chain <name> <prompt>`: the steps in order, each one's answer on stderr
 * as it ends, the last one on stdout. Ctrl+C cancels the step that is running.
 */
export async function chain(cwd: string, name: string | undefined, prompt: string, opts: { confirmLocalOnlyOff?: boolean; pause?: boolean; noPause?: boolean }) {
  if (!name) return chains(cwd);
  if (!prompt.trim()) fail(`uso: mimi chain ${name} "<petición>"`);
  let c;
  try {
    c = loadChain(name, cwd);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (!c) return fail(`no existe la cadena ${name} (mira las que hay con: mimi chains)`);

  const abort = new AbortController();
  const stop = () => (abort.signal.aborted ? process.exit(130) : (console.error("\nmimi: cancelando el paso en curso (Ctrl+C otra vez para salir ya)"), abort.abort()));
  process.on("SIGINT", stop);
  process.once("SIGTERM", () => abort.abort());

  console.error(`mimi · cadena ${c.name}: ${chainShape(c)}`);
  const result = await runChain({
    cwd,
    chain: c,
    input: prompt,
    source: "cli",
    signal: abort.signal,
    passphrase: askPassphrase,
    approve: process.stdin.isTTY ? approveInTerminal : undefined,
    review: process.stdin.isTTY ? reviewInTerminal : undefined,
    pauses: opts.noPause ? "skip" : opts.pause ? "all" : "ask",
    confirmLocalOnlyOff: opts.confirmLocalOnlyOff,
    onEvent: (e) => {
      if (e.type === "step_start") console.error(`\n▸ ${e.index + 1}/${e.total} ${e.agent}…`);
      else if (e.type === "picked") console.error(`mimi: ${e.from} elige a ${e.agent}`);
      else if (e.type === "reviewed") console.error(`mimi: ${{ continue: "sigue", edit: "sigue con tu versión", redo: `${e.agent} lo rehace con tus cambios`, cancel: "cancelada" }[e.action]}`);
      else if (e.type === "step_end") {
        const a = e.answer;
        console.error(`${a.status === "done" ? "✓" : "✗"} ${a.agent} · ${a.route} · ${a.runId}${a.error ? ` · ${a.error}` : ""}`);
        for (const check of a.checks) console.error(`  revisa: ${check}`);
        // Every step but the last one shows its answer here (to review it at a pause); the last goes to stdout.
        if (a.status === "done" && e.index + 1 < e.total) console.error(`\n${a.output}\n`);
      }
    },
  }).catch((error) => {
    if (error instanceof SessionError) {
      const detail = Array.isArray(error.detail) ? error.detail.map((d: any) => `\n  ${d.ref}: ${d.why}`).join("") : error.detail ? ` (${error.detail})` : "";
      fail(`${error.message}${detail}${error.message === "local_only_downgrade" ? "\nRepite con --confirm-local-only-off si quitaste tú localOnly." : ""}`);
    }
    throw error;
  });
  process.off("SIGINT", stop);
  if (result.output) console.log(result.output);
  if (result.status !== "done") {
    console.error(`mimi: la cadena no terminó: ${result.error ?? result.status}`);
    process.exit(result.status === "cancelled" ? 130 : 1);
  }
  console.error(`\nmimi: cadena ${c.name} terminada · runs: mimi runs, o en el dashboard desde ${result.rootRunId}`);
}

/** `mimi agents seed [--update] [--dry-run]`: the starting agents and chains in ~/.mimi. */
export async function seed(opts: { update?: boolean; dryRun?: boolean }) {
  const plan = planSeed({ update: opts.update });
  const label = { create: "nuevo     ", update: "actualizar", same: "igual     ", keep: "ya existe " };
  for (const f of plan) console.log(`${label[f.action]} ${f.kind === "agent" ? "agente" : "cadena"} ${f.name.padEnd(10)} ${f.why}`);
  const kept = plan.filter((f) => f.action === "keep").length;
  if (kept && !opts.update) console.log(`\n${kept} ya existen y no se tocan. Con --update se reescriben prompt, herramientas y contrato; se conservan modelo, fallback, MCP y middlewares (lo anterior queda en ~/.mimi/.history).`);
  if (opts.dryRun) return;
  const written = await applySeed(plan);
  console.log(written.length ? `\nEscrito: ${written.join(", ")}` : "\nNada que escribir.");
}
