import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { getHistory, loadWorkspace, registerWorkspace } from "@harness/core";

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

/**
 * `mimi dashboard`: registers this folder, starts the API (its own process,
 * from mimi's folder so no workspace .env loads) and opens the browser on it.
 */
export async function dashboard(cwd: string, wantedPort?: string) {
  const ws = registerWorkspace(getHistory(), loadWorkspace(cwd));
  const port = await freePort(wantedPort ? Number(wantedPort) : 7777);
  const token = randomBytes(24).toString("base64url");
  const api = spawn(process.execPath, ["src/index.ts"], {
    cwd: join(import.meta.dir, "../../api"),
    env: { ...process.env, PORT: String(port), MIMI_API_TOKEN: token },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => api.kill(signal));
  api.on("exit", (code) => process.exit(code ?? 0));

  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${base}openapi.json`).then((r) => r.ok, () => false)) break;
    await Bun.sleep(100);
  }
  const url = `${base}#token=${token}&ws=${ws}`;
  console.error(`mimi dashboard: ${base}  (carpeta: ${cwd})\nCtrl+C para cerrarlo.`);
  // The link carries the token: opened, not printed. If no browser opens, this is the way in.
  spawn("xdg-open", [url], { stdio: "ignore", detached: true })
    .on("error", () => console.error(`Ábrelo en el navegador: ${url}`))
    .unref();
}
