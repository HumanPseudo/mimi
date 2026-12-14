import { Hono } from "hono";
import { desc } from "drizzle-orm";
import { captureEnvKeys, ConfigError, findWorkspace, getHistory, listAgents, loadAccounts, tables, unlockVault } from "@harness/core";
import { runsRoute } from "./routes/runs";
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
process.env.PI_OFFLINE = "1"; // see apps/cli: Pi's startup network checks do not apply

const token = process.env.MIMI_API_TOKEN;
const app = new Hono();

app.get("/", (c) => c.text("Mimi Harness Running"));
app.get("/openapi.json", (c) => c.json(openapi));
app.get("/docs", (c) => c.html(swaggerHtml));

// D8: localhost only, plus a bearer token when MIMI_API_TOKEN is set.
app.use("*", async (c, next) => {
  if (token && c.req.path !== "/" && !["/openapi.json", "/docs"].includes(c.req.path) && c.req.header("authorization") !== `Bearer ${token}`) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }
  await next();
});

app.get("/workspaces", (c) => {
  const rows = getHistory().select().from(tables.workspaces).orderBy(desc(tables.workspaces.lastOpenedAt)).all();
  return c.json({ ok: true, workspaces: rows });
});

app.get("/agents", (c) => {
  const ref = c.req.query("workspace");
  const ws = ref ? findWorkspace(getHistory(), ref) : undefined;
  if (!ws) return c.json({ ok: false, error: "workspace_not_registered" }, 404);
  const agents = listAgents(ws.path).map(({ prompt, file, ...a }) => ({ ...a, promptChars: prompt.length }));
  return c.json({ ok: true, workspace: ws, agents });
});

app.route("/runs", runsRoute);

app.onError((err, c) => {
  if (err instanceof ConfigError) {
    console.error(err.message); // carries host paths: keep it server-side
    return c.json({ ok: false, error: "config_invalid" }, 400);
  }
  console.error(err);
  return c.json({ ok: false, error: "internal_error" }, 500);
});

const parsedPort = Number.parseInt(process.env.PORT ?? "7777", 10);

export default {
  hostname: process.env.MIMI_API_HOST ?? "127.0.0.1",
  port: Number.isFinite(parsedPort) ? parsedPort : 7777,
  fetch: app.fetch,
  idleTimeout: 255, // POST /runs is synchronous until phase 4
};
