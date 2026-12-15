import { Hono } from "hono";
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { and, desc, eq, like } from "drizzle-orm";
import {
  chainShape,
  errorText,
  findWorkspace,
  getHistory,
  LabError,
  labChainText,
  labProblems,
  labSetup,
  loadChain,
  loadWorkspace,
  mergeRunMeta,
  missingAgents,
  readConfigFile,
  runChain,
  SessionError,
  tables,
  writeConfigFile,
  type ChainResult,
} from "@harness/core";
import { announceApproval } from "../live";
import { waitForReview } from "./chains";

/**
 * The authorized lab of a workspace: its scope and microVM (`lab` in
 * .mimi/config.json), whether this machine can start it, and the `lab` chain.
 */
export const labRoute = new Hono();

const workspaceOf = (ref: unknown) => (typeof ref === "string" && ref ? findWorkspace(getHistory(), ref) : undefined);

/** Can this machine start a microVM with the image? Checked on every visit: it is cheap. */
function environment(image: string | null) {
  const binary = process.env.MATCHLOCK_BINARY || Bun.which("matchlock");
  let kvm = false;
  try {
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK);
    kvm = true;
  } catch {}
  let imageFound: boolean | null = null;
  if (binary && image) {
    const r = spawnSync(binary, ["image", "ls"], { encoding: "utf8", timeout: 10_000 });
    if (r.status === 0) {
      const tags = r.stdout.split("\n").slice(1).map((l) => l.split(/\s+/)[0]).filter(Boolean);
      const wanted = image.includes(":") ? image : `${image}:latest`;
      imageFound = tags.includes(wanted);
    }
  }
  return { matchlock: binary ?? null, kvm, image: imageFound };
}

/** The last launch of this workspace's lab: what scope it used, to flag a change since. */
function lastLaunch(workspaceId: string) {
  const row = getHistory()
    .select({ id: tables.runs.id, startedAt: tables.runs.startedAt, metaJson: tables.runs.metaJson })
    .from(tables.runs)
    .where(and(eq(tables.runs.workspaceId, workspaceId), like(tables.runs.metaJson, '%"labLaunch"%')))
    .orderBy(desc(tables.runs.startedAt))
    .limit(1)
    .get();
  if (!row) return null;
  const launch = JSON.parse(row.metaJson ?? "{}").labLaunch as { targetScope: string; allowHosts: string[] };
  return { runId: row.id, at: row.startedAt, ...launch };
}

labRoute.get("/", (c) => {
  const ws = workspaceOf(c.req.query("workspace"));
  if (!ws) return c.json({ ok: false, error: "workspace_required" }, 400);
  let workspace;
  try {
    workspace = loadWorkspace(ws.path);
  } catch (error) {
    return c.json({ ok: false, error: "workspace_config_invalid", detail: errorText(error) }, 422);
  }
  const lab = workspace.config.lab ?? null;
  const problems = lab ? labProblems(lab) : [];
  const setup = lab && !problems.length ? labSetup(workspace) : null;
  let chain = null;
  let chainError: string | null = null;
  try {
    const ch = loadChain("lab", ws.path);
    if (ch) chain = { scope: ch.scope, shape: chainShape(ch), missing: missingAgents(ch, ws.path), sandboxed: ch.steps.filter((s) => s.sandbox).map((s) => s.agent) };
  } catch (error) {
    chainError = errorText(error);
  }
  const last = lastLaunch(ws.id);
  const hosts = setup?.allowHosts ?? lab?.allowHosts;
  const changed = Boolean(last && lab && (last.targetScope !== lab.targetScope || JSON.stringify(last.allowHosts) !== JSON.stringify(hosts)));
  return c.json({ ok: true, workspace: ws, lab, problems, share: setup?.share ?? null, chain, chainError, environment: environment(lab?.image ?? null), lastLaunch: last, changedSinceLastLaunch: changed });
});

/** Writes the `lab` chain in the workspace (.mimi/chains/lab.md) when there is none. */
labRoute.post("/chain", async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { workspace?: string };
  const ws = workspaceOf(body.workspace);
  if (!ws) return c.json({ ok: false, error: "workspace_required" }, 400);
  const ref = { kind: "chain" as const, scope: "workspace" as const, name: "lab", workspace: ws.path };
  if (readConfigFile(ref).exists) return c.json({ ok: false, error: "chain_exists" }, 409);
  const evidenceDir = loadWorkspace(ws.path).config.lab?.evidenceDir;
  await writeConfigFile(ref, labChainText(evidenceDir), null);
  return c.json({ ok: true }, 201);
});

/**
 * Launches the `lab` chain inside the declared scope: every step records it,
 * the sandboxed steps run in the microVM. The click that calls this is the
 * user's confirmation of the scope shown next to it.
 */
labRoute.post("/runs", async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { workspace?: string; input?: string; pauses?: string; confirmLocalOnlyOff?: boolean };
  const ws = workspaceOf(body.workspace);
  if (!ws) return c.json({ ok: false, error: body.workspace ? "workspace_not_registered" : "workspace_required" }, body.workspace ? 404 : 400);
  const input = typeof body.input === "string" ? body.input.trim() : "";
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);

  let setup;
  try {
    setup = labSetup(loadWorkspace(ws.path));
  } catch (error) {
    if (error instanceof LabError) return c.json({ ok: false, error: "lab_invalid", detail: error.problems }, 422);
    return c.json({ ok: false, error: "workspace_config_invalid", detail: errorText(error) }, 422);
  }
  let chain;
  try {
    chain = loadChain("lab", ws.path);
  } catch (error) {
    return c.json({ ok: false, error: "chain_invalid", detail: errorText(error) }, 422);
  }
  if (!chain) return c.json({ ok: false, error: "chain_not_found" }, 404);
  const missing = missingAgents(chain, ws.path);
  if (missing.length) return c.json({ ok: false, error: "agent_not_found", detail: missing }, 422);

  let first: (runId: string | null) => void = () => {};
  const started = new Promise<string | null>((r) => (first = r));
  const done: Promise<ChainResult> = runChain({
    cwd: ws.path,
    chain,
    input,
    source: "api",
    confirmLocalOnlyOff: body.confirmLocalOnlyOff === true,
    onApprovalRequest: announceApproval,
    review: waitForReview(ws.id),
    pauses: body.pauses === "all" || body.pauses === "skip" ? body.pauses : "ask",
    lab: { targetScope: setup.targetScope, sandbox: setup.sandbox },
    onEvent: (e) => {
      if (e.type !== "step_run" || e.index !== 0) return;
      // What this launch authorized, on its root run: the next visit compares against it.
      mergeRunMeta(getHistory(), e.runId, { labLaunch: { targetScope: setup.targetScope, allowHosts: setup.allowHosts }, share: setup.share });
      first(e.runId);
    },
  }).catch((error): ChainResult => {
    if (error instanceof SessionError) first(null);
    return { status: "failed", error: errorText(error), output: "", rootRunId: null, steps: [] };
  });
  void done.then((r) => first(r.rootRunId));

  const rootRunId = await started;
  if (!rootRunId) {
    const r = await done;
    return c.json({ ok: false, error: r.error }, 502);
  }
  return c.json({ ok: true, rootRunId, chain: chain.name }, 202);
});
