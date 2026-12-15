import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { getHistory, loadWorkspace, mimiHome, registerWorkspace, writeFileAtomic } from "@harness/core";

/** First free port from `from` on 127.0.0.1. */
async function freePort(from: number): Promise<number> {
  for (let port = from; port < from + 50; port += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = createServer()
        .once("error", () => resolve(false))
        .once("listening", () => srv.close(() => resolve(true)))
        .listen(port, "127.0.0.1");
    });
    if (free) return port;
  }
  throw new Error(`no hay puertos libres desde ${from}`);
}

/** The dashboard mimi started, so every terminal shares one: ~/.mimi/dashboard.json (0600, it holds the token). */
type Running = { port: number; token: string; pid: number };
const statePath = () => join(mimiHome(), "dashboard.json");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The recorded dashboard if its process lives and answers with its token; otherwise the record is dropped. */
async function runningDashboard(): Promise<Running | null> {
  if (!existsSync(statePath())) return null;
  try {
    const s = JSON.parse(readFileSync(statePath(), "utf8")) as Running;
    if (alive(s.pid)) {
      const r = await fetch(`http://127.0.0.1:${s.port}/workspaces`, { headers: { Authorization: `Bearer ${s.token}` }, signal: AbortSignal.timeout(1000) });
      if (r.ok) return s;
    }
  } catch {
    // unreadable or not answering: start a new one
  }
  rmSync(statePath(), { force: true });
  return null;
}

/**
 * Starts the API in its own process, from mimi's folder so no workspace .env
 * loads, and waits until it answers. It gets this process's environment: call
 * it before a session takes the `env:` keys out of it.
 */
async function startApi(wantedPort: number | undefined, detached: boolean) {
  const port = await freePort(wantedPort ?? 7777);
  const token = randomBytes(24).toString("base64url");
  // Detached, from the TUI: its output would draw over the TUI, so it goes to a log.
  const log = detached ? openSync(join(mimiHome(), "dashboard.log"), "a") : "inherit";
  const api = spawn(process.execPath, ["src/index.ts"], {
    cwd: join(import.meta.dir, "../../api"),
    env: { ...process.env, PORT: String(port), MIMI_API_TOKEN: token },
    stdio: ["ignore", "ignore", log],
    detached,
  });
  if (detached) api.unref();
  const state: Running = { port, token, pid: api.pid! };
  writeFileAtomic(statePath(), JSON.stringify(state), 0o600);
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`http://127.0.0.1:${port}/openapi.json`).then((r) => r.ok, () => false)) break;
    await Bun.sleep(100);
  }
  return { api, state };
}

/** Opens the browser on this folder. The link carries the token: opened, not printed. */
function openBrowser(s: Running, wsId: string, onFail: (url: string) => void) {
  const url = `http://127.0.0.1:${s.port}/#token=${s.token}&ws=${wsId}`;
  spawn("xdg-open", [url], { stdio: "ignore", detached: true })
    .on("error", () => onFail(url))
    .unref();
}

/** `mimi dashboard`: in the foreground until Ctrl+C. A dashboard already running is reused. */
export async function dashboard(cwd: string, wantedPort?: string) {
  const ws = registerWorkspace(getHistory(), loadWorkspace(cwd));
  const existing = wantedPort ? null : await runningDashboard();
  if (existing) {
    console.error(`mimi dashboard: ya está abierto en http://127.0.0.1:${existing.port}/ (se cierra con mimi dashboard stop)`);
    openBrowser(existing, ws, (url) => console.error(`Ábrelo en el navegador: ${url}`));
    return;
  }
  const { api, state } = await startApi(wantedPort ? Number(wantedPort) : undefined, false);
  const forget = () => {
    if (existsSync(statePath()) && JSON.parse(readFileSync(statePath(), "utf8")).pid === state.pid) rmSync(statePath());
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => api.kill(signal));
  api.on("exit", (code) => {
    forget();
    process.exit(code ?? 0);
  });
  console.error(`mimi dashboard: http://127.0.0.1:${state.port}/  (carpeta: ${cwd})\nCtrl+C para cerrarlo.`);
  openBrowser(state, ws, (url) => console.error(`Ábrelo en el navegador: ${url}`));
}

/**
 * With the TUI: the shared dashboard (started in the background if none runs)
 * and the browser on this folder. It outlives the TUI, since other terminals
 * may use it: `mimi dashboard stop` ends it. Returns a line for the terminal.
 */
export async function dashboardWithTui(cwd: string): Promise<string> {
  try {
    const ws = registerWorkspace(getHistory(), loadWorkspace(cwd));
    const s = (await runningDashboard()) ?? (await startApi(undefined, true)).state;
    // A failure to open the browser shows up after the TUI draws: say nothing then, `mimi dashboard` opens it again.
    openBrowser(s, ws, () => {});
    return `dashboard: http://127.0.0.1:${s.port}/ (mimi dashboard lo vuelve a abrir, mimi dashboard stop lo cierra, --no-dashboard no lo lanza)`;
  } catch (error) {
    return `dashboard: no se pudo abrir (${error instanceof Error ? error.message : error}); mira ~/.mimi/dashboard.log`;
  }
}

/** `mimi dashboard stop`: ends the dashboard mimi started. */
export async function stopDashboard() {
  const s = await runningDashboard();
  if (!s) return console.error("No hay ningún dashboard de mimi abierto.");
  process.kill(s.pid, "SIGTERM");
  rmSync(statePath(), { force: true });
  console.error(`Dashboard de http://127.0.0.1:${s.port}/ cerrado.`);
}
