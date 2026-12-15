import { Hono } from "hono";
import { asc, desc, eq } from "drizzle-orm";
import { findWorkspace, getHistory, listApprovals, openSession, savedSession, SessionError, tables, type OpenSession } from "@harness/core";
import { streamSSE } from "hono/streaming";
import { announceApproval, getLive, startChat } from "../live";
import { assertAllowHostsWithinScope, assertScopeWithin, normalizeAllowHosts, type SandboxConfig } from "@harness/sandbox";

type RunBody = {
  /** Workspace id or absolute path; it must have been opened once with `mimi`. */
  workspace?: string;
  agent?: string;
  input?: string;
  title?: string;
  targetScope?: unknown;
  parentRunId?: string;
  /** Required to run without localOnly after a localOnly run of the same workspace. */
  confirmLocalOnlyOff?: boolean;
  sandbox?: Record<string, unknown> | null;
  /** Answer when the first turn ends (scripts, chains) instead of 202 right away. */
  wait?: boolean;
};

const SESSION_ERRORS: Record<string, 400 | 404 | 409> = {
  agent_not_found: 404,
  session_not_found: 409,
  agent_without_model: 409,
  no_model_available: 409,
  no_local_model_available: 409,
  local_only_downgrade: 409,
  vault_locked: 409,
  budget_exceeded: 409,
  sandbox_requires_bash_tool: 400,
};

function parseTargetScope(value: unknown): string | null {
  const items = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : [];
  const joined = items.map((s) => s.trim()).filter(Boolean).join(", ");
  return joined ? joined.slice(0, 4000) : null;
}

function parseSandbox(value: unknown, targetScope: string | null): SandboxConfig | null {
  if (value === undefined || value === null || value === false) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("sandbox_invalid");
  if (!targetScope) throw new Error("target_scope_required");
  const b = value as Record<string, any>;
  const allowHosts = normalizeAllowHosts(b.allowHosts);
  assertAllowHostsWithinScope(allowHosts, targetScope);
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => (Number.isFinite(v) ? Number(v) : undefined);
  return {
    image: str(b.image) ?? process.env.MIMI_SANDBOX_IMAGE ?? "mi-lab-tools:latest",
    allowHosts,
    allowPrivateIps: typeof b.allowPrivateIps === "boolean" ? b.allowPrivateIps : undefined,
    cpus: num(b.cpus),
    memoryMb: num(b.memoryMb),
    workingDir: str(b.workingDir),
    timeoutSeconds: num(b.timeoutSeconds),
    dnsServers: Array.isArray(b.dnsServers) ? b.dnsServers.filter((d: unknown): d is string => typeof d === "string" && d.trim() !== "") : undefined,
    binaryPath: str(b.binaryPath),
  };
}

const allowHostsOf = (metaJson: string | null): string[] | undefined => {
  try {
    return JSON.parse(metaJson ?? "null")?.sandbox?.allowHosts ?? undefined;
  } catch {
    return undefined;
  }
};

export const runsRoute = new Hono();

runsRoute.get("/", (c) => {
  const db = getHistory();
  const ref = c.req.query("workspace");
  const ws = ref ? findWorkspace(db, ref) : undefined;
  if (ref && !ws) return c.json({ ok: false, error: "workspace_not_registered" }, 404);
  const rows = db
    .select()
    .from(tables.runs)
    .where(ws ? eq(tables.runs.workspaceId, ws.id) : undefined)
    .orderBy(desc(tables.runs.startedAt))
    .limit(50)
    .all();
  return c.json({ ok: true, runs: rows });
});

runsRoute.get("/:id", (c) => {
  const db = getHistory();
  const id = c.req.param("id");
  const run = db.select().from(tables.runs).where(eq(tables.runs.id, id)).get();
  if (!run) return c.json({ ok: false, error: "run_not_found" }, 404);
  const liveRun = getLive(id);
  return c.json({
    ok: true,
    run,
    live: liveRun ? { kind: liveRun.kind, busy: liveRun.busy } : null,
    resumable: !liveRun && savedSession(run) !== null,
    messages: db.select().from(tables.messages).where(eq(tables.messages.runId, id)).orderBy(asc(tables.messages.seq)).all(),
    toolCalls: db.select().from(tables.toolCalls).where(eq(tables.toolCalls.runId, id)).orderBy(asc(tables.toolCalls.startedAt)).all(),
    usageEvents: db.select().from(tables.usageEvents).where(eq(tables.usageEvents.runId, id)).orderBy(asc(tables.usageEvents.measuredAt)).all(),
    approvals: listApprovals(db, { runId: id }),
  });
});

/** The whole chain the run belongs to: its root and every descendant, oldest first. */
runsRoute.get("/:id/chain", (c) => {
  const db = getHistory();
  const byId = (id: string) => db.select().from(tables.runs).where(eq(tables.runs.id, id)).get();
  let root = byId(c.req.param("id"));
  if (!root) return c.json({ ok: false, error: "run_not_found" }, 404);
  for (let depth = 0; root.parentRunId && depth < 20; depth += 1) {
    const parent = byId(root.parentRunId);
    if (!parent) break;
    root = parent;
  }
  const chain = [root];
  for (let i = 0; i < chain.length && chain.length < 50; i += 1) {
    chain.push(...db.select().from(tables.runs).where(eq(tables.runs.parentRunId, chain[i].id)).all());
  }
  chain.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const runs = chain.map((r) => ({ ...r, toolCalls: db.select().from(tables.toolCalls).where(eq(tables.toolCalls.runId, r.id)).all() }));
  return c.json({ ok: true, rootRunId: root.id, count: runs.length, runs });
});

runsRoute.post("/", async (c) => {
  const db = getHistory();
  const body = (await c.req.json().catch(() => ({}))) as RunBody;
  const input = typeof body.input === "string" ? body.input.trim() : "";
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);

  const parentRunId = typeof body.parentRunId === "string" && body.parentRunId.trim() ? body.parentRunId.trim() : null;
  const parent = parentRunId ? db.select().from(tables.runs).where(eq(tables.runs.id, parentRunId)).get() : null;
  if (parentRunId && !parent) return c.json({ ok: false, error: "parent_run_not_found" }, 404);

  // A chained run stays in its parent's workspace.
  const ws = body.workspace ? findWorkspace(db, body.workspace) : parent ? findWorkspace(db, parent.workspaceId) : undefined;
  if (!ws) return c.json({ ok: false, error: body.workspace ? "workspace_not_registered" : "workspace_required" }, body.workspace ? 404 : 400);
  if (parent && parent.workspaceId !== ws.id) return c.json({ ok: false, error: "parent_workspace_mismatch" }, 400);

  // A child inherits its parent's scope and allowed hosts as a ceiling.
  const targetScope = parseTargetScope(body.targetScope) ?? parent?.targetScope ?? null;
  let sandbox: SandboxConfig | null;
  try {
    sandbox = parseSandbox(body.sandbox, targetScope);
    if (parent) {
      assertScopeWithin(
        { targetScope, allowHosts: sandbox?.allowHosts },
        { targetScope: parent.targetScope, allowHosts: allowHostsOf(parent.metaJson) },
      );
    }
  } catch (error) {
    return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
  }

  let s: OpenSession;
  try {
    s = await openSession({
      cwd: ws.path,
      source: "api",
      agent: typeof body.agent === "string" && body.agent ? body.agent : undefined,
      confirmLocalOnlyOff: body.confirmLocalOnlyOff === true,
      sandbox,
      onApprovalRequest: announceApproval,
      persistSessions: true,
      run: { title: typeof body.title === "string" ? body.title.trim() || null : null, parentRunId, targetScope },
    });
  } catch (error) {
    if (error instanceof SessionError) {
      return c.json({ ok: false, error: error.message, detail: error.detail ?? null }, SESSION_ERRORS[error.message] ?? 400);
    }
    throw error;
  }

  const chat = startChat(s);
  const turn = chat.send(input);
  if (!body.wait) return c.json({ ok: true, runId: chat.id, routingReason: s.routingReason }, 202);
  await turn;
  await chat.close(); // one-shot: no session (or sandbox) left behind
  const run = db.select().from(tables.runs).where(eq(tables.runs.id, chat.id)).get();
  return c.json({ ok: chat.status === "done", run, routingReason: s.routingReason }, chat.status === "done" ? 201 : 502);
});

type Chat = ReturnType<typeof startChat>;
const resuming = new Map<string, Promise<Chat>>();

/**
 * The live chat of a run, reopened from its saved Pi session when it closed
 * (idle, or the API restarted). Two requests at once share one reopening.
 */
async function chatOf(id: string, confirmLocalOnlyOff: boolean): Promise<Chat | { refused: string; status: 404 | 409 | 400; detail?: unknown }> {
  const liveRun = getLive(id);
  if (liveRun) return liveRun.kind === "chat" ? (liveRun as Chat) : { refused: "run_not_chat", status: 409 };
  const pending = resuming.get(id);
  if (pending) return pending;
  const db = getHistory();
  const run = db.select().from(tables.runs).where(eq(tables.runs.id, id)).get();
  if (!run) return { refused: "run_not_found", status: 404 };
  const sessionFile = savedSession(run);
  if (!sessionFile) return { refused: "run_not_resumable", status: 409 };
  const ws = findWorkspace(db, run.workspaceId);
  if (!ws) return { refused: "workspace_not_registered", status: 404 };
  const meta = JSON.parse(run.metaJson ?? "{}") as { agentOverride?: Record<string, unknown> };
  const opening = openSession({
    cwd: ws.path,
    source: "api",
    agent: run.agent ?? undefined,
    agentOverride: meta.agentOverride,
    inheritLocalOnly: run.localOnly,
    confirmLocalOnlyOff,
    onApprovalRequest: announceApproval,
    resume: { runId: id, sessionFile },
  }).then(startChat);
  resuming.set(id, opening);
  try {
    return await opening;
  } catch (error) {
    if (error instanceof SessionError) return { refused: error.message, status: SESSION_ERRORS[error.message] ?? 400, detail: error.detail ?? null };
    throw error;
  } finally {
    resuming.delete(id);
  }
}

/** Reopens a closed chat so a client can follow its events before sending. */
runsRoute.post("/:id/resume", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { confirmLocalOnlyOff?: boolean };
  const chat = await chatOf(c.req.param("id"), body.confirmLocalOnlyOff === true);
  if ("refused" in chat) return c.json({ ok: false, error: chat.refused, detail: chat.detail ?? null }, chat.status);
  return c.json({ ok: true, runId: chat.id });
});

/** Another message in a chat; a closed one is reopened from its saved session. */
runsRoute.post("/:id/messages", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { input?: string; confirmLocalOnlyOff?: boolean };
  const input = typeof body.input === "string" ? body.input.trim() : "";
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);
  const chat = await chatOf(c.req.param("id"), body.confirmLocalOnlyOff === true);
  if ("refused" in chat) return c.json({ ok: false, error: chat.refused, detail: chat.detail ?? null }, chat.status);
  if (chat.busy) return c.json({ ok: false, error: "run_busy" }, 409);
  void chat.send(input);
  return c.json({ ok: true, runId: chat.id }, 202);
});

/** Stops the current turn (chat) or the script (skill). A chat stays open for more messages. */
runsRoute.post("/:id/cancel", (c) => {
  const run = getLive(c.req.param("id"));
  if (!run) return c.json({ ok: false, error: "run_not_live" }, 404);
  run.cancel();
  return c.json({ ok: true, runId: run.id });
});

/** Closes a live chat now instead of after the idle timeout. */
runsRoute.delete("/:id/live", async (c) => {
  const run = getLive(c.req.param("id"));
  if (!run) return c.json({ ok: false, error: "run_not_live" }, 404);
  await run.close();
  return c.json({ ok: true, runId: run.id });
});

/**
 * Server-sent events of a live run: status, text (the assistant's text so far),
 * message, tool_start, tool_end, output (skills) and closed. Not live: one status event.
 */
runsRoute.get("/:id/events", (c) => {
  const id = c.req.param("id");
  const run = getLive(id);
  const stored = getHistory().select().from(tables.runs).where(eq(tables.runs.id, id)).get();
  if (!stored) return c.json({ ok: false, error: "run_not_found" }, 404);
  return streamSSE(c, async (stream) => {
    const send = (e: object) => stream.writeSSE({ data: JSON.stringify(e) });
    if (!run) {
      await send({ type: "status", status: stored.status, busy: false, live: false });
      return;
    }
    await send({ type: "status", status: run.status, busy: run.busy, live: true, error: run.error ?? null, log: run.log });
    const listener = (e: object) => void send(e).catch(() => undefined);
    run.listeners.add(listener);
    stream.onAbort(() => void run.listeners.delete(listener));
    while (!stream.aborted && getLive(id) === run) {
      await stream.sleep(15000);
      await stream.writeSSE({ event: "ping", data: "" }).catch(() => undefined);
    }
    run.listeners.delete(listener);
  });
});
