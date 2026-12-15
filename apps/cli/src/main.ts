import { readFileSync, realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { chain, chains, seed } from "./chain";
import { initTheme, InteractiveMode, runPrintMode } from "@earendil-works/pi-coding-agent";
import { mimiHeader } from "./header";
import {
  captureEnvKeys,
  ConfigError,
  createModelRuntime,
  accountPauses,
  credentialProblem,
  failureWhy,
  deliverKeys,
  finishRun,
  runOutcome,
  getHistory,
  hasIdentity,
  initIdentity,
  isLocalAccount,
  listAgents,
  listSecrets,
  loadAccounts,
  openSession,
  removeSecret,
  saveAccounts,
  SessionError,
  setSecret,
  hasSecret,
  tables,
  findWorkspace,
  listSkills,
  listProposals,
  approveProposal,
  rejectProposal,
  runSkill,
  importSkills,
  listLibrary,
  libraryDir,
  enableSkills,
  disableSkills,
  loadWorkspace,
  registerWorkspace,
  getBudget,
  setBudget,
  monthOf,
  spendByAccount,
  spendByWorkspace,
  indexWorkspace,
  searchWorkspace,
  embedAccess,
  citation,
  hasRag,
  buildInventory,
  checkContext,
  readContextProposal,
  approveContextProposal,
  rejectContextProposal,
} from "@harness/core";
import { AccountSchema, NameSchema, type Account } from "@harness/shared";
import { desc, eq } from "drizzle-orm";
import { askHidden, confirm } from "./ask";
import { dashboard, dashboardWithTui, stopDashboard } from "./dashboard";
import { migrate } from "./migrate";

// Read once, before anything is spawned, so no child process inherits it.
const envPassphrase = process.env.MIMI_PASSPHRASE;
delete process.env.MIMI_PASSPHRASE;
const askPassphrase = async () => {
  if (envPassphrase) return envPassphrase;
  if (!process.stdin.isTTY) fail("hace falta la frase de paso: usa una terminal o MIMI_PASSPHRASE");
  return askHidden("Frase de paso de mimi: ");
};

const HELP = `mimi: agentes por carpeta

  mimi [--agent <nombre>] [-p <prompt>]     abre la TUI (o responde una vez con -p)
  mimi dashboard [--port <n>] | stop        abre el dashboard en esta carpeta (lo reutiliza si ya está abierto) o lo cierra
  mimi init [lab|dev|audio]                 prepara el contexto de IA de la carpeta (como /init en la TUI)
  mimi context check | show | approve | reject  verifica el contexto, o revisa la propuesta de /init
  mimi agents                               agentes de esta carpeta y globales
  mimi agents seed [--update] [--dry-run]   crea los agentes y cadenas de partida en ~/.mimi
  mimi chains                               cadenas de agentes (~/.mimi/chains, .mimi/chains)
  mimi chain <nombre> "<petición>"          ejecuta una cadena: cada paso pasa su respuesta al siguiente
       [--pause | --no-pause]               pausa tras cada paso para revisar, o ninguna (por defecto: los pasos con pause)
  mimi runs                                 últimos runs de esta carpeta
  mimi account list | check [<n>] [--ping]
  mimi account add <n> --provider <p> --auth <secret:x|env:X|pi-login|none> [--base-url <url>] [--model <id>]...
  mimi account pause | resume | remove <n>
  mimi secret init | list | set <n> | rotate <n> | remove <n>
  mimi migrate <harness.db>                 pasa la configuración antigua a ~/.mimi (no sobrescribe)
  mimi run <skill> [args…]                  ejecuta el script de una skill sin modelo (0 tokens)
  mimi skill list | approve <n> | reject <n>  skills y propuestas del agente
  mimi skill import                         copia a ~/.mimi/skills las skills de Claude, OpenCode y ~/.agents
  mimi skill library                        la biblioteca; ● = activa en esta carpeta
  mimi skill enable | disable <n>…          activa o quita skills de la biblioteca en esta carpeta
  mimi usage [--month AAAA-MM]              gasto del mes por cuenta y por workspace, frente a límites
  mimi budget [--usd <n>] [--tokens <n>] [--clear]  presupuesto mensual de esta carpeta
  mimi index [--full]                       indexa las fuentes de .mimi/rag.json (solo lo que cambió)
  mimi search <texto> [--mode grep|vector|hybrid]  busca en el índice, como la herramienta search

  --confirm-local-only-off   acepta abrir sin localOnly tras un run localOnly
  --no-dashboard             abre la TUI sin lanzar el dashboard
  MIMI_PASSPHRASE            frase de paso sin preguntar (se borra del entorno al leerla)`;

// `mimi run <skill> …`: everything after the skill name belongs to its script.
const argv = process.argv.slice(2);
const cwdAt = argv[0] === "--cwd" ? 2 : 0;
const runArgs = argv[cwdAt] === "run" ? argv.slice(cwdAt + 1) : null;

const parsed = (() => {
  try {
    return parseArgs({
      args: runArgs ? argv.slice(0, cwdAt) : argv,
      allowPositionals: true,
      options: {
        cwd: { type: "string" },
        agent: { type: "string", short: "a" },
        print: { type: "string", short: "p" },
        "confirm-local-only-off": { type: "boolean" },
        provider: { type: "string" },
        auth: { type: "string" },
        "base-url": { type: "string" },
        model: { type: "string", multiple: true },
        billing: { type: "string" },
        ping: { type: "boolean" },
        month: { type: "string" },
        usd: { type: "string" },
        tokens: { type: "string" },
        clear: { type: "boolean" },
        full: { type: "boolean" },
        mode: { type: "string" },
        port: { type: "string" },
        update: { type: "boolean" },
        "dry-run": { type: "boolean" },
        pause: { type: "boolean" },
        "no-pause": { type: "boolean" },
        "no-dashboard": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    // A missing value or an unknown option: say which, without a stack trace.
    const e = error as { code?: string; message?: string };
    const option = e.message?.match(/--[\w-]+/)?.[0] ?? "";
    const why =
      e.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" ? `falta el valor de ${option}${option === "--agent" ? " (mira los agentes con: mimi agents)" : ""}`
      : e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? `opción desconocida ${option}`
      : (e.message ?? String(error));
    console.error(`mimi: ${why}\n\n${HELP}`);
    process.exit(2);
  }
})();
const { values: flags, positionals } = parsed;

// mimi pins Pi's version and does not load the personal Pi packages, so Pi's
// startup checks (new version, package updates, catalog refresh) do not apply.
// The model catalog comes from the cache that the personal `pi` keeps fresh.
process.env.PI_OFFLINE = "1";

const cwd = flags.cwd ?? process.cwd();
process.chdir(cwd);

const fail = (msg: string): never => {
  console.error(`mimi: ${msg}`);
  process.exit(1);
};

async function main() {
  if (runArgs) return run(runArgs[0] ?? fail("uso: mimi run <skill> [args…]"), runArgs.slice(1));
  const [cmd, sub, name] = positionals;
  if (flags.help) return console.log(HELP);
  if (!cmd) return session();
  // `mimi init`: the TUI (or -p) starting with /init, which drafts in the open.
  if (cmd === "init") return session(`/init ${sub ?? ""}`.trim());
  if (cmd === "context") return context(sub);
  if (cmd === "dashboard") return sub === "stop" ? stopDashboard() : dashboard(cwd, flags.port);
  if (cmd === "agents") return sub === "seed" ? seed({ update: flags.update, dryRun: flags["dry-run"] }) : agents();
  if (cmd === "chains") return chains(cwd);
  if (cmd === "chain") return chain(cwd, sub, flags.print ?? positionals.slice(2).join(" "), { confirmLocalOnlyOff: flags["confirm-local-only-off"], pause: flags.pause, noPause: flags["no-pause"] });
  if (cmd === "runs") return runs();
  if (cmd === "account") return account(sub, name);
  if (cmd === "secret") return secret(sub, name);
  if (cmd === "skill") return skill(sub, name, positionals.slice(2));
  if (cmd === "usage") return usage();
  if (cmd === "budget") return budget();
  if (cmd === "index") return index();
  if (cmd === "search") return search(positionals.slice(1).join(" "));
  if (cmd === "migrate") return migrate(sub ?? fail("uso: mimi migrate <ruta a harness.db>"));
  fail(`orden desconocida: ${cmd}\n\n${HELP}`);
}

async function session(initial?: string) {
  let s;
  // Filled once the session is open; the header renders after that.
  const headerInfo = { workspace: "", agent: "" };
  // The TUI comes with the dashboard, to use both at once. Before the session:
  // the API needs the env: keys the session takes out of this process.
  const interactive = process.stdin.isTTY && flags.print === undefined;
  const dashboardLine = interactive && !flags["no-dashboard"] ? await dashboardWithTui(cwd) : null;
  try {
    s = await openSession({
      cwd,
      source: "cli",
      agent: flags.agent,
      passphrase: askPassphrase,
      // Without a terminal nobody can answer: untrusted, and nothing is saved.
      askTrust: process.stdin.isTTY ? (path) => confirm(`${path} tiene recursos de proyecto (.pi/: MCP, ajustes, skills). ¿Confías en esta carpeta?`) : undefined,
      confirmLocalOnlyOff: flags["confirm-local-only-off"],
      persistSessions: true,
      extensions: [mimiHeader(headerInfo)],
    });
  } catch (error) {
    if (error instanceof SessionError) {
      const detail = Array.isArray(error.detail) ? error.detail.map((d: any) => `\n  ${d.ref}: ${d.why}`).join("") : error.detail ? ` (${error.detail})` : "";
      const hint: Record<string, string> = {
        local_only_downgrade: "\nEl último run de esta carpeta fue localOnly. Si lo has quitado tú, repite con --confirm-local-only-off.",
        agent_not_found: "\nElige un modelo en el dashboard (mimi dashboard), o crea ~/.mimi/agents/<nombre>.md.",
        agent_without_model: "\nEl agente no tiene modelo: elígelo en el dashboard (mimi dashboard → Agentes).",
        no_model_available: "\nNinguna cuenta de la cadena se puede usar: revísalas en el dashboard (mimi dashboard → Cuentas).",
        budget_exceeded: "\nSube o quita el presupuesto con mimi budget, o en el dashboard (Gasto).",
      };
      fail(`${error.message}${detail}${hint[error.message] ?? ""}`);
    }
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }

  // Pi's TUI ends the process itself (/quit, Ctrl+C): close the run synchronously.
  // Exit 0 is not success: a provider error (401, 503) ends the turn and the TUI goes on.
  process.once("exit", (code) => {
    const o = runOutcome(s.runtime.session.messages, { limitStop: s.limitStop() });
    finishRun(getHistory(), s.runId(), code === 0 ? { status: o.status, error: o.error } : { status: code === 143 ? "cancelled" : "failed", error: o.error });
  });
  // A kill (timeout, systemd, terminal closed) must also close the run: turn it into an exit.
  process.once("SIGTERM", () => process.exit(143));
  console.error(`mimi · ${s.workspace.name} · agente ${s.agent.name} · ${s.routingReason}${s.localOnly ? " · localOnly" : ""}`);
  if (dashboardLine) console.error(dashboardLine);

  // Without a terminal, /init leaves its proposal for `mimi context approve`.
  if (flags.print !== undefined || (initial && !process.stdin.isTTY)) {
    let code = await runPrintMode(s.runtime, { mode: "text", initialMessage: initial ?? flags.print });
    const stop = s.limitStop();
    if (stop) {
      console.error(`mimi: ${stop}`);
      code = 1;
    }
    const o = runOutcome(s.runtime.session.messages, { limitStop: stop });
    if (code === 0 && o.status !== "done") code = 1;
    if (o.status === "failed" && o.error && o.error !== stop) console.error(`mimi: ${o.error}`);
    for (const c of s.outputChecks()) console.error(`mimi: revisa la respuesta: ${c}`);
    await s.close(code === 0 ? "done" : o.status === "cancelled" ? "cancelled" : "failed", o.error ?? undefined);
    process.exit(code);
  }
  Object.assign(headerInfo, { workspace: s.workspace.name, agent: s.agent.name });
  initTheme(s.runtime.services.settingsManager.getTheme(), true);
  await new InteractiveMode(s.runtime, { startupDiagnostics: s.runtime.takeUnreportedDiagnostics(), initialMessage: initial }).run();
}

function context(sub?: string) {
  if (!sub || sub === "check") {
    const inv = buildInventory(cwd);
    if (!inv.loaded) fail("esta carpeta no tiene contexto de IA: prepáralo con mimi init");
    const r = checkContext(cwd, readFileSync(`${cwd}/${inv.loaded}`, "utf8"), inv);
    console.log(`${inv.loaded}: ${r.citations} citas verificadas${r.ok ? ", sin problemas" : ""}`);
    for (const p of r.problems) console.log(`  problema: ${p}`);
    for (const n of r.notes) console.log(`  aviso: ${n}`);
    if (!r.ok) process.exit(1);
    return;
  }
  const p = readContextProposal(cwd);
  if (sub === "show") {
    if (!p) return console.log("(sin propuesta de contexto; créala con mimi init)");
    console.log(`${p.mode === "append" ? "Añadir al final de" : "Crear"} ${p.target} · ${p.createdAt}`);
    for (const f of p.template) console.log(`  ${f.exists ? "ya existe" : "nuevo    "}  ${f.path}  (${f.why})`);
    if (p.check) console.log(`Verificación: ${p.check.citations} citas${p.check.problems.length ? `; problemas: ${p.check.problems.join("; ")}` : ""}${p.check.notes.length ? `; avisos: ${p.check.notes.join("; ")}` : ""}`);
    if (p.review) console.log(`Revisión:\n${p.review}`);
    if (p.text) console.log(`\n${p.text}`);
    return;
  }
  if (!p) fail("no hay propuesta de contexto en esta carpeta");
  if (sub === "approve") return console.log(`Escrito: ${approveContextProposal(cwd).join(", ") || "(nada nuevo)"}`);
  if (sub === "reject") {
    rejectContextProposal(cwd);
    return console.log("Propuesta descartada.");
  }
  fail("uso: mimi context check | show | approve | reject");
}

async function run(name: string, args: string[]) {
  const { exitCode } = await runSkill({ db: getHistory(), workspace: loadWorkspace(cwd), name, args, onOutput: (t) => process.stdout.write(t) });
  process.exit(exitCode);
}

async function skill(sub?: string, name?: string, names: string[] = []) {
  if (sub === "import") {
    const r = importSkills();
    console.log(`Biblioteca ${libraryDir()}: ${r.added.length} nuevas, ${r.kept.length} ya estaban (no se sobrescriben).`);
    if (r.added.length) console.log(`  nuevas: ${r.added.join(", ")}`);
    if (r.skipped.length) console.log(`  sin nombre válido o sin description: ${r.skipped.join(", ")}`);
    return;
  }
  if (sub === "library") {
    const on = new Set(loadWorkspace(cwd).config.skills ?? []);
    for (const s of listLibrary()) console.log(`${on.has(s.name) ? "●" : " "} ${s.name.padEnd(28)} ${s.description.slice(0, 70)}`);
    return;
  }
  if (sub === "enable" || sub === "disable") {
    if (!names.length) fail(`uso: mimi skill ${sub} <nombre>…`);
    const now = await (sub === "enable" ? enableSkills(cwd, names) : disableSkills(cwd, names));
    return console.log(`Skills de la biblioteca activas aquí: ${now.join(", ") || "ninguna"}`);
  }
  if (!sub || sub === "list") {
    for (const s of listSkills(cwd)) console.log(`${s.name.padEnd(20)} ${s.scope.padEnd(9)} ${s.run ? `mimi run ${s.name}` : "(sin script)".padEnd(9)}  ${s.description.slice(0, 60)}`);
    for (const s of listProposals(cwd)) console.log(`${s.name.padEnd(20)} propuesta mimi skill approve ${s.name}  ${s.description.slice(0, 50)}`);
    return;
  }
  if (!name) fail(`uso: mimi skill ${sub} <nombre>`);
  if (sub === "approve") {
    approveProposal(cwd, name!);
    return console.log(`Skill ${name} guardada en .pi/skills/${name}/.`);
  }
  if (sub === "reject") {
    rejectProposal(cwd, name!);
    return console.log(`Propuesta ${name} descartada.`);
  }
  fail(`skill ${sub}: orden desconocida`);
}

const usd = (n: number) => `$${n.toFixed(2)}`;

function usage() {
  if (flags.month && !/^\d{4}-\d{2}$/.test(flags.month)) fail("--month: AAAA-MM");
  const db = getHistory();
  const month = monthOf(flags.month);
  let accounts: ReturnType<typeof loadAccounts> = {};
  try {
    accounts = loadAccounts();
  } catch {
    // spend is still worth showing
  }
  const byAccount = spendByAccount(db, month);
  const ym = `${month.from.getFullYear()}-${String(month.from.getMonth() + 1).padStart(2, "0")}`;
  console.log(`Gasto de ${ym} por cuenta:`);
  for (const n of [...new Set([...Object.keys(accounts), ...Object.keys(byAccount)])].sort()) {
    const s = byAccount[n] ?? { costUsd: 0, tokens: 0, requests: 0, errors: 0 };
    const l = accounts[n]?.limits;
    const limit = [l?.monthlyUsd !== undefined ? `de ${usd(l.monthlyUsd)}` : "", l?.monthlyTokens !== undefined ? `${s.tokens}/${l.monthlyTokens} tokens` : ""].filter(Boolean).join(", ");
    console.log(`  ${n.padEnd(18)} ${usd(s.costUsd).padStart(9)} ${String(s.tokens).padStart(10)} tokens ${String(s.requests).padStart(5)} resp.${limit ? `  límite: ${limit}` : ""}`);
  }
  const byWs = spendByWorkspace(db, month);
  console.log("Por workspace:");
  for (const w of db.select().from(tables.workspaces).all()) {
    const s = byWs[w.id];
    const b = getBudget(db, w.id);
    if (!s && !b) continue;
    const budget = b ? `  presupuesto: ${[b.monthlyUsd !== null ? usd(b.monthlyUsd) : "", b.monthlyTokens !== null ? `${b.monthlyTokens} tokens` : ""].filter(Boolean).join(", ")}` : "";
    console.log(`  ${w.name.padEnd(18)} ${usd(s?.costUsd ?? 0).padStart(9)} ${String(s?.tokens ?? 0).padStart(10)} tokens${budget}  ${w.path}`);
  }
}

function budget() {
  const db = getHistory();
  const id = registerWorkspace(db, loadWorkspace(cwd));
  const num = (v: string | undefined, name: string) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : fail(`--${name}: un número ≥ 0`);
  };
  if (flags.clear) setBudget(db, id, null);
  else if (flags.usd !== undefined || flags.tokens !== undefined) {
    const current = getBudget(db, id) ?? { monthlyUsd: null, monthlyTokens: null };
    const t = num(flags.tokens, "tokens");
    setBudget(db, id, { monthlyUsd: num(flags.usd, "usd") ?? current.monthlyUsd, monthlyTokens: t === undefined ? current.monthlyTokens : Math.floor(t) });
  }
  const b = getBudget(db, id);
  console.log(b ? `Presupuesto mensual: ${b.monthlyUsd !== null ? usd(b.monthlyUsd) : "sin límite en $"} · ${b.monthlyTokens !== null ? `${b.monthlyTokens} tokens` : "sin límite de tokens"}` : "Sin presupuesto.");
}

const noRag = () => fail("esta carpeta no tiene .mimi/rag.json (ver README: RAG)");

async function index() {
  if (!hasRag(cwd)) noRag();
  try {
    const { stats } = await indexWorkspace({ history: getHistory(), workspace: loadWorkspace(cwd), access: embedAccess(askPassphrase), full: flags.full, onProgress: (l) => process.stdout.write(l) });
    process.exit(stats.failed ? 1 : 0);
  } catch (error) {
    fail(error instanceof ConfigError ? error.message : error instanceof Error ? error.message : String(error));
  }
}

async function search(query: string) {
  if (!hasRag(cwd)) noRag();
  if (!query) fail("uso: mimi search <texto>");
  if (flags.mode && !["grep", "vector", "hybrid"].includes(flags.mode)) fail("--mode: grep, vector o hybrid");
  const workspace = loadWorkspace(cwd);
  try {
    const r = await searchWorkspace({ history: getHistory(), workspace, query, mode: flags.mode as any, localOnly: Boolean(workspace.config.localOnly), access: embedAccess(askPassphrase) });
    if (r.note) console.error(`mimi: ${r.note}`);
    for (const [i, h] of r.hits.entries()) console.log(`[${i + 1}] ${citation(h)}  (${r.mode} ${h.score.toFixed(3)})\n${h.text.slice(0, 400)}\n`);
    if (!r.hits.length) console.log("Sin resultados.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(message === "rag_not_indexed" ? "aún no hay índice: mimi index" : message);
  }
}

function agents() {
  for (const a of listAgents(cwd)) {
    console.log(`${a.name.padEnd(16)} ${a.scope.padEnd(9)} ${a.model ?? "(sin modelo)"}${a.fallback?.length ? ` → ${a.fallback.join(" → ")}` : ""}${a.localOnly ? "  localOnly" : ""}`);
  }
}

function runs() {
  const db = getHistory();
  const ws = findWorkspace(db, realpathSync(cwd));
  if (!ws) return console.log("Esta carpeta aún no tiene runs.");
  const rows = db.select().from(tables.runs).where(eq(tables.runs.workspaceId, ws.id)).orderBy(desc(tables.runs.startedAt)).limit(20).all();
  for (const r of rows) {
    const input = (r.input ?? "").replace(/\s+/g, " ").slice(0, 50);
    console.log(`${r.startedAt.toISOString().slice(0, 16)} ${r.status.padEnd(9)} ${(r.agent ?? r.title ?? "").padEnd(10)} ${r.account ?? "-"}/${r.model ?? "-"}  ${input}`);
  }
}

async function account(sub?: string, name?: string) {
  const accounts = loadAccounts();
  const need = () => (name && accounts[name] ? name : fail(`cuenta desconocida: ${name ?? "(falta el nombre)"}`));

  if (!sub || sub === "list" || sub === "check") {
    captureEnvKeys(accounts);
    const runtime = await createModelRuntime(accounts);
    const names = sub === "check" && name ? [need()] : Object.keys(accounts);
    if (sub === "check" && flags.ping) await deliverKeys(runtime, accounts, names, askPassphrase);
    const pauses = accountPauses();
    for (const n of names) {
      const a = accounts[n];
      const problem = credentialProblem(a, runtime);
      let line = `${n.padEnd(18)} ${a.provider.padEnd(10)} ${a.auth.padEnd(24)} ${isLocalAccount(a) ? "local " : "      "}${a.paused ? "pausada " : ""}${problem ?? "credencial ok"}`;
      const failed = pauses.why(n);
      if (failed) line += `  (falló hace poco: ${failed})`;
      if (sub === "check" && flags.ping && !problem && !a.paused) line += `  ${await ping(runtime, n, a)}`;
      console.log(line);
    }
    return;
  }
  if (sub === "add") {
    if (!name || !NameSchema.safeParse(name).success) fail("nombre de cuenta inválido (minúsculas, dígitos y guiones)");
    if (accounts[name!]) fail(`la cuenta ${name} ya existe`);
    const parsed = AccountSchema.safeParse({
      provider: flags.provider,
      auth: flags.auth,
      baseUrl: flags["base-url"],
      models: flags.model,
      billing: flags.billing,
    });
    if (!parsed.success) fail(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    saveAccounts({ ...accounts, [name!]: parsed.data! });
    const auth = parsed.data!.auth;
    if (auth.startsWith("secret:") && !hasSecret(auth.slice(7))) console.log(`Falta el secreto: mimi secret set ${auth.slice(7)}`);
    return console.log(`Cuenta ${name} añadida.`);
  }
  if (sub === "pause" || sub === "resume") {
    const n = need();
    saveAccounts({ ...accounts, [n]: { ...accounts[n], paused: sub === "pause" ? true : undefined } });
    return console.log(`Cuenta ${n} ${sub === "pause" ? "en pausa" : "activa"}.`);
  }
  if (sub === "remove") {
    const n = need();
    const { [n]: _, ...rest } = accounts;
    saveAccounts(rest);
    return console.log(`Cuenta ${n} eliminada.`);
  }
  fail(`account ${sub}: orden desconocida`);
}

/** A minimal request with the account's first listed model. */
async function ping(runtime: Awaited<ReturnType<typeof createModelRuntime>>, name: string, a: Account): Promise<string> {
  const first = a.models?.[0];
  const id = typeof first === "string" ? first : first?.id;
  if (!id) return "(sin modelo para probar)";
  const model = runtime.getModel(a.baseUrl ? name : a.provider, id);
  if (!model) return `modelo desconocido: ${id}`;
  const r = await runtime.completeSimple(model, { messages: [{ role: "user", content: "Responde solo: ok", timestamp: Date.now() }] });
  return r.stopReason === "error" ? `error: ${failureWhy(r.errorMessage)}` : "responde";
}

async function secret(sub?: string, name?: string) {
  if (sub === "init") {
    if (hasIdentity()) fail("la identidad ya existe (~/.mimi/identity.age)");
    const p1 = await askHidden("Nueva frase de paso: ");
    const p2 = await askHidden("Repítela: ");
    if (p1 !== p2) fail("las frases no coinciden");
    await initIdentity(p1);
    return console.log("Identidad post-cuántica creada. Haz copia de ~/.mimi/identity.age y recuerda la frase: sin ellas se pierden los secretos.");
  }
  if (!sub || sub === "list") return console.log(listSecrets().join("\n") || "(sin secretos)");
  if (!name || !NameSchema.safeParse(name).success) fail("nombre de secreto inválido");
  if (sub === "set" || sub === "rotate") {
    if (sub === "set" && hasSecret(name!)) fail(`${name} ya existe; usa rotate`);
    if (sub === "rotate" && !hasSecret(name!)) fail(`${name} no existe; usa set`);
    if (!hasIdentity()) fail("primero: mimi secret init");
    await setSecret(name!, (await askHidden(`Valor de ${name} (no se muestra): `)).trim());
    return console.log(`Secreto ${name} guardado.`);
  }
  if (sub === "remove") {
    removeSecret(name!);
    return console.log(`Secreto ${name} eliminado.`);
  }
  fail(`secret ${sub}: orden desconocida`);
}

main().catch((error) => { if (process.env.MIMI_DEBUG) console.error(error); fail(error instanceof Error ? error.message : String(error)); });
