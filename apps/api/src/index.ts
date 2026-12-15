import { Hono } from "hono";
import { desc } from "drizzle-orm";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { captureEnvKeys, expireStaleApprovals, ConfigConflictError, ConfigError, ConfigInvalidError, getHistory, loadAccounts, tables, unlockVault } from "@harness/core";
import { closeAll } from "./live";
import { configRoute, HttpError } from "./routes/config";
import { runsRoute } from "./routes/runs";
import { chainsRoute } from "./routes/chains";
import { labRoute } from "./routes/lab";
import { openapi, swaggerHtml } from "./openapi";

// Credentials leave the environment before any session spawns a process.
const passphrase = process.env.MIMI_PASSPHRASE;
delete process.env.MIMI_PASSPHRASE;
if (passphrase) await unlockVault(passphrase);
try {
  captureEnvKeys(loadAccounts());
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
}
expireStaleApprovals(getHistory()); // nobody can answer what a previous process left waiting
process.env.PI_OFFLINE = "1"; // see apps/cli: Pi's startup network checks do not apply

// D8: always a token. Without MIMI_API_TOKEN, a new one each start. It leaves
// the environment too: the agent's bash must not be able to call this API.
const ownToken = Boolean(process.env.MIMI_API_TOKEN);
const token = process.env.MIMI_API_TOKEN || randomBytes(24).toString("base64url");
delete process.env.MIMI_API_TOKEN;
const expected = Buffer.from(`Bearer ${token}`);
const authorized = (header: string | undefined) => {
  const got = Buffer.from(header ?? "");
  return got.length === expected.length && timingSafeEqual(got, expected);
};

const app = new Hono();

// The dashboard (apps/web): static files, no data in them. Its scripts come only from here.
const web = join(import.meta.dir, "../../web");
const webRoot = web.endsWith("/") ? web : web + "/";
const STATIC_EXT = new Set([".html", ".js", ".css", ".svg", ".png", ".ico", ".map", ".woff", ".woff2"]);

function webAsset(pathname: string) {
  const rel = (pathname === "/" ? "/index.html" : pathname).replace(/^\/+/, "");
  if (!rel || rel.includes("..") || rel.includes("\\")) return null;
  const ext = rel.slice(rel.lastIndexOf(".")).toLowerCase();
  if (!ext || !STATIC_EXT.has(ext)) return null;
  const full = join(web, rel);
  if (full !== web && !full.startsWith(webRoot)) return null;
  return Bun.file(full);
}

app.get("/openapi.json", (c) => c.json(openapi));
app.get("/docs", (c) => c.html(swaggerHtml));

app.use("*", async (c, next) => {
  if (c.req.method === "GET" && webAsset(c.req.path)) return next();
  if (["/openapi.json", "/docs"].includes(c.req.path)) return next();
  if (!authorized(c.req.header("authorization"))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  await next();
});

app.get("*", async (c, next) => {
  const file = webAsset(c.req.path);
  if (file && (await file.exists())) {
    const res = new Response(file);
    res.headers.set("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  await next();
});

app.get("/workspaces", (c) => {
  const rows = getHistory().select().from(tables.workspaces).orderBy(desc(tables.workspaces.lastOpenedAt)).all();
  return c.json({ ok: true, workspaces: rows });
});

app.route("/runs", runsRoute);
app.route("/chains", chainsRoute);
app.route("/lab", labRoute);
app.route("/", configRoute);

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ ok: false, error: err.message }, err.status);
  if (err instanceof ConfigConflictError) return c.json({ ok: false, error: err.message, hash: err.hash }, 409);
  if (err instanceof ConfigInvalidError) return c.json({ ok: false, error: err.message, detail: err.detail }, 422);
  if (err instanceof ConfigError) {
    console.error(err.message); // carries host paths: keep it server-side
    return c.json({ ok: false, error: "config_invalid", detail: err.detail }, 400);
  }
  console.error(err);
  return c.json({ ok: false, error: "internal_error" }, 500);
});

// Live chats and scripts end as cancelled, not running forever.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void closeAll().finally(() => process.exit(signal === "SIGINT" ? 130 : 143)));
}

const parsedPort = Number.parseInt(process.env.PORT ?? "7777", 10);
const hostname = process.env.MIMI_API_HOST ?? "127.0.0.1";
const port = Number.isFinite(parsedPort) ? parsedPort : 7777;
const url = `http://${hostname === "0.0.0.0" ? "127.0.0.1" : hostname}:${port}/`;
console.log(ownToken ? `mimi dashboard: ${url} (token: MIMI_API_TOKEN)` : `mimi dashboard: ${url}#token=${token}`);

export default {
  hostname,
  port,
  fetch: app.fetch,
  idleTimeout: 255, // POST /runs?wait and the event streams (pinged every 15 s)
};
