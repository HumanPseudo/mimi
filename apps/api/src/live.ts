import { embedAccess, finishRun, getHistory, indexWorkspace, redactDeep, redactText, reopenRun, runSkill, textOf, type ApprovalRow, type OpenSession, type Workspace } from "@harness/core";

/**
 * Runs that are still in this process: a chat whose Pi session stays open for
 * more messages, or a skill script. Clients follow them through events and can
 * cancel them. The history in SQLite is the record; this is only the live part.
 */

export type RunStatus = "running" | "done" | "failed" | "cancelled";
export type LiveEvent = Record<string, unknown> & { type: string };

export type LiveRun = {
  id: string;
  kind: "chat" | "skill" | "index";
  busy: boolean;
  status: RunStatus;
  error?: string;
  /** Skill output so far, for clients that connect late. */
  log: string;
  listeners: Set<(e: LiveEvent) => void>;
  cancel(): void;
  close(): Promise<void>;
};

/** A chat session closes after this long without messages. */
const IDLE_MS = Number(process.env.MIMI_CHAT_IDLE_MS ?? 30 * 60_000);
const live = new Map<string, LiveRun>();

export const getLive = (id: string) => live.get(id);

function emit(run: LiveRun, event: LiveEvent) {
  for (const listener of run.listeners) listener(event);
}

function setStatus(run: LiveRun, status: RunStatus, error?: string) {
  run.status = status;
  run.error = error;
  emit(run, { type: "status", status, busy: run.busy, error: error ?? null });
}

/** Keeps an opened session live and forwards its events, redacted. */
export function startChat(s: OpenSession): LiveRun & { send(input: string): Promise<void> } {
  const db = getHistory();
  const id = s.runId();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let lastText = 0;

  const run: LiveRun & { send(input: string): Promise<void> } = {
    id,
    kind: "chat",
    busy: false,
    status: "running",
    log: "",
    listeners: new Set(),
    cancel() {
      if (!run.busy) return;
      cancelled = true;
      void s.runtime.session.abort();
    },
    async close() {
      clearTimeout(idle);
      live.delete(id);
      await s.close(run.status === "running" ? "cancelled" : run.status, run.error);
      emit(run, { type: "closed" });
    },
    async send(input: string) {
      if (run.busy) throw new Error("run_busy");
      run.busy = true;
      cancelled = false;
      clearTimeout(idle);
      if (run.status !== "running") reopenRun(db, id);
      setStatus(run, "running");
      let status: RunStatus = "done";
      let error: string | undefined;
      try {
        await s.runtime.session.prompt(input);
        const last = s.runtime.session.messages.at(-1) as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
        if (s.limitStop()) {
          status = "failed";
          error = s.limitStop()!;
        } else if (cancelled || last?.stopReason === "aborted") status = "cancelled";
        else if (last?.role === "assistant" && last.stopReason === "error") {
          status = "failed";
          error = last.errorMessage;
        }
      } catch (e) {
        status = "failed";
        error = e instanceof Error ? e.message : String(e);
      }
      finishRun(db, id, { status, error: error ?? null });
      run.busy = false;
      setStatus(run, status, error);
      idle = setTimeout(() => void run.close(), IDLE_MS);
    },
  };

  s.runtime.session.subscribe((event: any) => {
    if (event.type === "message_update" && event.assistantMessageEvent?.type === "thinking_start") {
      emit(run, { type: "thinking" }); // reasoning models can think for a minute before any text
    } else if (event.type === "message_update" && event.message?.role === "assistant") {
      // Whole text so far, at most every 100 ms: a key split across deltas is still masked.
      if (Date.now() - lastText < 100) return;
      lastText = Date.now();
      emit(run, { type: "text", text: redactText(textOf(event.message.content)) });
    } else if (event.type === "message_end") {
      const m = event.message ?? {};
      emit(run, { type: "message", role: m.role ?? "unknown", text: redactText(textOf(m.content)).slice(0, 20000), toolName: m.toolName ?? null });
    } else if (event.type === "tool_execution_start") {
      emit(run, { type: "tool_start", id: event.toolCallId, name: event.toolName, args: redactDeep(event.args) });
    } else if (event.type === "tool_execution_end") {
      emit(run, { type: "tool_end", id: event.toolCallId, name: event.toolName, isError: Boolean(event.isError) });
    }
  });

  live.set(id, run);
  return run;
}

/** A tool call of a live chat waits for a decision: tell whoever follows the run. */
export function announceApproval(row: ApprovalRow) {
  const run = row.runId ? live.get(row.runId) : undefined;
  if (run) emit(run, { type: "approval", id: row.id, toolName: row.toolName, args: JSON.parse(row.argsJson ?? "{}"), reason: row.reason });
}

type TaskHooks = { onStart(runId: string): void; onOutput(chunk: string): void; signal: AbortSignal };

/**
 * A task with output and no model (a skill's script, an index): resolves with
 * its run id once it is running; the output and the end arrive as events.
 * `work` resolves with the final status of the run it recorded.
 */
function startTask(kind: LiveRun["kind"], work: (hooks: TaskHooks) => Promise<{ status: RunStatus; error?: string }>): Promise<string> {
  const controller = new AbortController();
  let run: LiveRun | undefined;
  const end = (status: RunStatus, error?: string) => {
    if (!run) return;
    run.busy = false;
    setStatus(run, status, error);
    setTimeout(() => live.delete(run!.id), 60_000); // late clients still get the output for a minute
  };
  return new Promise((resolve, reject) => {
    work({
      signal: controller.signal,
      onStart(id) {
        run = {
          id,
          kind,
          busy: true,
          status: "running",
          log: "",
          listeners: new Set(),
          cancel: () => controller.abort(),
          async close() {
            if (run!.busy) {
              controller.abort();
              finishRun(getHistory(), id, { status: "cancelled" }); // the process may exit before the task does
            }
            live.delete(id);
          },
        };
        live.set(id, run);
        resolve(id);
      },
      onOutput(chunk) {
        if (!run) return;
        const text = redactText(chunk);
        run.log = (run.log + text).slice(-20000);
        emit(run, { type: "output", text });
      },
    })
      .then(({ status, error }) => end(controller.signal.aborted ? "cancelled" : status, error))
      .catch((e) => {
        const message = e instanceof Error ? e.message : String(e);
        if (run) end(controller.signal.aborted ? "cancelled" : "failed", message);
        else reject(e);
      });
  });
}

/** A skill's script, like `mimi run`. */
export const startSkill = (workspace: Workspace, name: string, args: string[]) =>
  startTask("skill", async ({ onStart, onOutput, signal }) => {
    const { exitCode } = await runSkill({ db: getHistory(), workspace, name, args, source: "api", signal, onStart, onOutput });
    return exitCode === 0 ? { status: "done" } : { status: "failed", error: `exit ${exitCode}` };
  });

/** `mimi index` for the folder's .mimi/rag.json. */
export const startIndex = (workspace: Workspace, full: boolean) =>
  startTask("index", async ({ onStart, onOutput, signal }) => {
    const { stats } = await indexWorkspace({ history: getHistory(), workspace, access: embedAccess(), full, source: "api", onStart, onProgress: onOutput, signal });
    return stats.failed ? { status: "failed", error: `${stats.failed} archivos con error` } : { status: "done" };
  });

/** On shutdown: stop what is running and record it. */
export async function closeAll() {
  for (const run of [...live.values()]) {
    run.cancel();
    await run.close().catch(() => undefined);
  }
}
