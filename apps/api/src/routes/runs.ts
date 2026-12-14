import { Hono } from "hono";
import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { runs, messages, toolCalls, usageEvents, runState } from "../db/schema";
import { makeId } from "../lib/ids";
import { pickModelPolicy, resolveAgent, toPublicPolicy } from "../lib/agent-runtime";
import { PROJECT_NOTES_INSTRUCTION, resolveProject, type Project } from "../lib/projects";
import {
  assertAllowHostsWithinScope,
  createHarnessSession,
  normalizeAllowHosts,
  type HarnessSession,
  type SandboxConfig,
} from "@harness/pi-adapter";

type SandboxBody = {
  image?: string;
  allowHosts?: unknown;
  allowPrivateIps?: boolean;
  cpus?: number;
  memoryMb?: number;
  workingDir?: string;
  timeoutSeconds?: number;
  dnsServers?: string[];
  binaryPath?: string;
};

type RunBody = {
  agentId?: string;
  input?: string;
  taskScope?: string;
  title?: string;
  targetScope?: unknown;
  parentRunId?: string;
  project?: string;
  /** Required to run a project whose last run was localOnly after its config dropped localOnly. */
  confirmLocalOnlyOff?: boolean;
  sandbox?: SandboxBody | null;
};

function parseTargetScope(value: unknown): string | null {
  if (Array.isArray(value)) {
    const items = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    return items.length > 0 ? items.join(", ").slice(0, 4000) : null;
  }
  if (typeof value === "string" && value.trim()) return value.trim().slice(0, 4000);
  return null;
}

function parseSandbox(value: unknown, targetScope: string | null): SandboxConfig | null {
  if (value === undefined || value === null || value === false) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("sandbox_invalid");
  if (!targetScope) throw new Error("target_scope_required");

  const body = value as SandboxBody;
  const allowHosts = normalizeAllowHosts(body.allowHosts);
  assertAllowHostsWithinScope(allowHosts, targetScope);

  const image =
    typeof body.image === "string" && body.image.trim()
      ? body.image.trim()
      : (process.env.MIMI_SANDBOX_IMAGE ?? "mi-lab-tools:latest");

  return {
    image,
    allowHosts,
    allowPrivateIps: typeof body.allowPrivateIps === "boolean" ? body.allowPrivateIps : undefined,
    cpus: Number.isFinite(body.cpus) ? Number(body.cpus) : undefined,
    memoryMb: Number.isFinite(body.memoryMb) ? Number(body.memoryMb) : undefined,
    workingDir: typeof body.workingDir === "string" && body.workingDir.trim() ? body.workingDir.trim() : undefined,
    timeoutSeconds: Number.isFinite(body.timeoutSeconds) ? Number(body.timeoutSeconds) : undefined,
    dnsServers: Array.isArray(body.dnsServers)
      ? body.dnsServers.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : undefined,
    binaryPath: typeof body.binaryPath === "string" && body.binaryPath.trim() ? body.binaryPath.trim() : undefined,
  };
}

function taskScopeOf(run: typeof runs.$inferSelect): string {
  try {
    const meta = run.metaJson ? JSON.parse(run.metaJson) : null;
    return typeof meta?.taskScope === "string" ? meta.taskScope : "default";
  } catch {
    return "default";
  }
}

async function collectChainRuns(rootId: string, limit = 50): Promise<Array<typeof runs.$inferSelect>> {
  const collected: Array<typeof runs.$inferSelect> = [];
  const seen = new Set<string>();
  const queue = [rootId];

  while (queue.length > 0 && collected.length < limit) {
    const id = queue.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const run = await db.query.runs.findFirst({ where: eq(runs.id, id) });
    if (!run) continue;
    collected.push(run);

    const children = await db.select({ id: runs.id }).from(runs).where(eq(runs.parentRunId, id));
    for (const child of children) {
      if (!seen.has(child.id)) queue.push(child.id);
    }
  }

  const rank = (run: typeof runs.$inferSelect): number => {
    const scope = taskScopeOf(run);
    if (scope === "nist_planning") return 0;
    if (scope === "nist_execution") return 1;
    if (scope === "nist_review") return 2;
    return 3;
  };

  return collected.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    return a.startedAt.getTime() - b.startedAt.getTime();
  });
}

function wasLocalOnly(metaJson: string | null | undefined): boolean {
  try {
    return JSON.parse(metaJson ?? "null")?.project?.localOnly === true;
  } catch {
    return false;
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(String(value));
  }
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof (part as any).text === "string") {
          return (part as any).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content && typeof content === "object" && "text" in (content as any) && typeof (content as any).text === "string") {
    return (content as any).text;
  }
  return "";
}

export const runsRoute = new Hono();

runsRoute.get("/", async (c) => {
  const project = c.req.query("project");
  const rows = await db
    .select()
    .from(runs)
    .where(project ? eq(runs.project, project) : undefined)
    .orderBy(desc(runs.startedAt))
    .limit(50);
  return c.json({ ok: true, runs: rows });
});

runsRoute.get("/:id/chain", async (c) => {
  const id = c.req.param("id");
  const requested = await db.query.runs.findFirst({ where: eq(runs.id, id) });
  if (!requested) return c.json({ ok: false, error: "run_not_found" }, 404);

  let root = requested;
  const seen = new Set<string>();
  for (let depth = 0; root.parentRunId && depth < 20; depth += 1) {
    if (seen.has(root.id)) break;
    seen.add(root.id);
    const parent = await db.query.runs.findFirst({ where: eq(runs.id, root.parentRunId) });
    if (!parent) break;
    root = parent;
  }

  const chain = await collectChainRuns(root.id);
  const runsWithTools = await Promise.all(
    chain.map(async (run) => {
      const tcs = await db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.runId, run.id))
        .orderBy(toolCalls.startedAt);
      return { ...run, taskScope: taskScopeOf(run), toolCalls: tcs };
    }),
  );

  return c.json({
    ok: true,
    rootRunId: root.id,
    requestedRunId: id,
    count: runsWithTools.length,
    runs: runsWithTools,
  });
});

runsRoute.get("/:id", async (c) => {
  const id = c.req.param("id");
  const run = await db.query.runs.findFirst({ where: eq(runs.id, id) });
  if (!run) return c.json({ ok: false, error: "run_not_found" }, 404);

  const [msgs, tcs, usage, state] = await Promise.all([
    db.select().from(messages).where(eq(messages.runId, id)).orderBy(messages.seq),
    db.select().from(toolCalls).where(eq(toolCalls.runId, id)).orderBy(toolCalls.startedAt),
    db.select().from(usageEvents).where(eq(usageEvents.runId, id)).orderBy(usageEvents.measuredAt),
    db.query.runState.findFirst({ where: eq(runState.runId, id) }),
  ]);

  return c.json({ ok: true, run, messages: msgs, toolCalls: tcs, usageEvents: usage, state: state ?? null });
});

runsRoute.post("/", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as RunBody;
  const parentRunId =
    typeof body.parentRunId === "string" && body.parentRunId.trim() ? body.parentRunId.trim() : null;

  const parent = parentRunId ? await db.query.runs.findFirst({ where: eq(runs.id, parentRunId) }) : null;
  if (parentRunId && !parent) return c.json({ ok: false, error: "parent_run_not_found" }, 404);

  // A chained run stays in its parent's project, so it keeps the same folder
  // and the same localOnly policy.
  const requestedProject = typeof body.project === "string" && body.project.trim() ? body.project.trim() : null;
  if (parent?.project && requestedProject && requestedProject !== parent.project) {
    return c.json({ ok: false, error: "parent_project_mismatch" }, 400);
  }
  const projectName = requestedProject ?? parent?.project ?? null;

  let project: Project | null = null;
  if (projectName) {
    try {
      project = resolveProject(projectName);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (/^projects?_/.test(code)) {
        return c.json({ ok: false, error: code }, code === "project_not_found" ? 404 : 400);
      }
      console.error("resolveProject failed", error); // fs errors carry host paths: keep them server-side
      return c.json({ ok: false, error: "project_unreadable" }, 500);
    }
  }

  // .mimi/config.json lives where the agent can write. Turning localOnly off
  // after a localOnly run therefore needs an explicit confirmation from the caller.
  // ponytail: this guards against the agent editing the file, not against a
  // caller with API access; that needs the token from the plan (D8).
  if (project && !project.config.localOnly && body.confirmLocalOnlyOff !== true) {
    const [last] = await db
      .select({ metaJson: runs.metaJson })
      .from(runs)
      .where(eq(runs.project, project.name))
      .orderBy(desc(runs.startedAt))
      .limit(1);
    if (wasLocalOnly(last?.metaJson)) {
      return c.json({ ok: false, error: "project_local_only_downgrade" }, 409);
    }
  }

  // Request fields win; the project's .mimi/config.json supplies defaults.
  const agentId = typeof body.agentId === "string" && body.agentId ? body.agentId : (project?.config.agentId ?? "");
  const input = typeof body.input === "string" ? body.input.trim() : "";
  const taskScope =
    typeof body.taskScope === "string" && body.taskScope.trim()
      ? body.taskScope.trim()
      : (project?.config.defaultTaskScope ?? "default");
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : null;
  const targetScope = parseTargetScope(body.targetScope);

  if (!agentId) return c.json({ ok: false, error: "agentId_required" }, 400);
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);

  let sandbox: SandboxConfig | null;
  try {
    sandbox = parseSandbox(body.sandbox, targetScope);
  } catch (error) {
    return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
  }

  // ponytail: project files are not mounted in the microVM yet; refuse the mix.
  if (sandbox && project) return c.json({ ok: false, error: "sandbox_with_project_unsupported" }, 400);

  const resolved = await resolveAgent(agentId);
  if (!resolved) return c.json({ ok: false, error: "agent_not_found" }, 404);
  if (resolved.agent.status !== "active") return c.json({ ok: false, error: "agent_not_active" }, 409);

  // localOnly projects never reach a cloud provider, and never fall through to
  // Pi's default model (which may be a cloud one) when no local route exists.
  const routing = project?.config.localOnly
    ? resolved.routing.filter((p) => p.providerKind === "local")
    : resolved.routing;
  const { policy, reason } = pickModelPolicy(routing, taskScope);
  if (project?.config.localOnly && !policy) {
    return c.json({ ok: false, error: "project_local_only_no_local_model" }, 409);
  }
  const allowedTools = resolved.tools.filter((t) => t.enabled).map((t) => t.name);

  if (sandbox && !allowedTools.includes("bash")) {
    return c.json({ ok: false, error: "sandbox_requires_bash_tool" }, 400);
  }

  const runId = makeId("run");
  const startedAt = new Date();
  const now = () => new Date();

  const runMeta = {
    taskScope,
    toolSource: resolved.toolSource,
    effective: resolved.effective,
    selectedPolicyId: policy?.id ?? null,
    targetScope,
    parentRunId,
    project: project ? { name: project.name, path: project.path, localOnly: project.config.localOnly ?? false } : null,
    sandbox: sandbox
      ? {
          image: sandbox.image,
          allowHosts: sandbox.allowHosts,
          allowPrivateIps: sandbox.allowPrivateIps ?? null,
          cpus: sandbox.cpus ?? null,
          memoryMb: sandbox.memoryMb ?? null,
          workingDir: sandbox.workingDir ?? null,
          timeoutSeconds: sandbox.timeoutSeconds ?? null,
        }
      : null,
  };

  await db.insert(runs).values({
    id: runId,
    agentId: resolved.agent.id,
    roleId: resolved.role.id,
    status: "running",
    title,
    input,
    providerAccountId: policy?.providerAccountId ?? null,
    modelId: policy?.modelId ?? null,
    routingReason: reason,
    targetScope,
    parentRunId,
    project: project?.name ?? null,
    startedAt,
    metaJson: safeJson(runMeta),
  });

  await db.insert(runState).values({
    runId,
    phase: "running",
    lastMessageSeq: 0,
    checkpointJson: safeJson({ stage: "started" }),
    updatedAt: now(),
  });

  // store user input as first message
  await db.insert(messages).values({
    id: makeId("msg"),
    runId,
    seq: 1,
    role: "user",
    content: input,
    createdAt: now(),
  });
  await db.update(runState).set({ lastMessageSeq: 1, updatedAt: now() }).where(eq(runState.runId, runId));

  let session: HarnessSession | null = null;

  try {
    session = await createHarnessSession({
      allowedTools,
      systemPrompt: project
        ? `${resolved.effective.systemPrompt ?? ""}\n${PROJECT_NOTES_INSTRUCTION}`.trim()
        : resolved.effective.systemPrompt,
      cwd: project?.path ?? null,
      model: policy
        ? {
            providerName: policy.providerName,
            providerKind: policy.providerKind,
            modelKey: policy.modelKey,
            displayName: policy.modelDisplayName,
            baseUrl: policy.providerBaseUrl,
            apiKeyEnvRef: policy.providerAccountAuthRef,
            contextWindow: policy.contextWindow,
            inputCostPer1mMicro: policy.inputCostPer1mMicro,
            outputCostPer1mMicro: policy.outputCostPer1mMicro,
            supportsTools: policy.supportsTools,
          }
        : null,
      sandbox,
    });

    if (session.sandbox) {
      await db
        .update(runs)
        .set({ metaJson: safeJson({ ...runMeta, sandbox: session.sandbox.info }) })
        .where(eq(runs.id, runId));
    }

    const result = await session.prompt(input);

    // Persist session messages (best-effort; keeps a full audit trail)
    const sessionMessages = (session as any).messages as any[] | undefined;
    let seq = 1; // already stored user
    const persistedToolCallIds = new Map<string, string>();

    if (Array.isArray(sessionMessages) && sessionMessages.length > 0) {
      // Reset to rebuild deterministically from session snapshot
      await db.delete(messages).where(eq(messages.runId, runId));
      await db.delete(toolCalls).where(eq(toolCalls.runId, runId));
      seq = 0;

      const recordToolResult = async (source: any, fallbackKey?: string) => {
        const toolName = String(source?.toolName ?? source?.name ?? "unknown");
        const key = String(source?.toolCallId ?? source?.id ?? fallbackKey ?? "");
        const existing = key ? persistedToolCallIds.get(key) : undefined;
        const isError = Boolean(source?.isError);
        const resultJson = safeJson(source?.content ?? source);
        const error = isError ? extractTextContent(source?.content) || "tool_error" : null;
        const durationMs = Number.isFinite(source?.durationMs) ? Number(source.durationMs) : null;

        if (existing) {
          await db
            .update(toolCalls)
            .set({ status: isError ? "error" : "ok", resultJson, error, durationMs })
            .where(eq(toolCalls.id, existing));
        } else {
          await db.insert(toolCalls).values({
            id: makeId("tc"),
            runId,
            agentId: resolved.agent.id,
            toolName,
            resultJson,
            status: isError ? "error" : "ok",
            error,
            durationMs,
            startedAt: now(),
          });
        }
      };

      for (const m of sessionMessages) {
        seq += 1;
        const role = typeof m?.role === "string" ? m.role : "assistant";
        const content = extractTextContent(m?.content);
        const messageId = makeId("msg");
        await db.insert(messages).values({
          id: messageId,
          runId,
          seq,
          role,
          content: content || null,
          contentJson: safeJson(m),
          createdAt: now(),
        });

        // capture tool calls if present on assistant messages
        const parts = Array.isArray(m?.content) ? m.content : [];
        for (const part of parts) {
          if (part && typeof part === "object" && (part as any).type === "toolCall") {
            const toolName = String((part as any).name ?? "unknown");
            const tcId = makeId("tc");
            const toolCallKey = String((part as any).id ?? `${seq}:${toolName}`);
            persistedToolCallIds.set(toolCallKey, tcId);
            await db.insert(toolCalls).values({
              id: tcId,
              runId,
              agentId: resolved.agent.id,
              toolName,
              argsJson: safeJson((part as any).arguments ?? {}),
              status: "running",
              startedAt: now(),
            });
          }
          if (part && typeof part === "object" && (part as any).type === "toolResult") {
            await recordToolResult(part);
          }
        }

        // Pi stores tool output as a separate message with role "toolResult".
        if (m?.role === "toolResult") {
          await recordToolResult(m);
        }
      }
    } else {
      // Fallback: store the prompt result as assistant output
      seq += 1;
      const outputText = typeof result === "string" ? result : extractTextContent((result as any)?.content) || safeJson(result);
      await db.insert(messages).values({
        id: makeId("msg"),
        runId,
        seq,
        role: "assistant",
        content: outputText,
        contentJson: safeJson(result),
        createdAt: now(),
      });
    }

    const finalMessages = await db.select().from(messages).where(eq(messages.runId, runId)).orderBy(desc(messages.seq)).limit(1);
    const output = finalMessages[0]?.content ?? (typeof result === "string" ? result : safeJson(result));
    const lastMsgJson = finalMessages[0]?.contentJson ? JSON.parse(finalMessages[0].contentJson as string) : null;
    const modelError = typeof lastMsgJson?.errorMessage === "string" ? lastMsgJson.errorMessage : null;
    const endedAt = now();

    if (modelError) {
      throw new Error(modelError);
    }

    await db
      .update(runs)
      .set({ status: "done", output, endedAt })
      .where(eq(runs.id, runId));

    await db
      .update(runState)
      .set({ phase: "done", lastMessageSeq: seq, checkpointJson: safeJson({ stage: "done" }), updatedAt: endedAt })
      .where(eq(runState.runId, runId));

    // Usage event (best-effort). Token counts unknown in this harness path, so record a request event.
    if (policy) {
      await db.insert(usageEvents).values({
        id: makeId("usage"),
        runId,
        agentId: resolved.agent.id,
        roleId: resolved.role.id,
        providerAccountId: policy.providerAccountId,
        modelId: policy.modelId,
        billingUnit: policy.providerKind === "local" ? "local_compute" : "request",
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costMicro: policy.providerKind === "local" ? 0 : null,
        inputCostPer1mMicroSnapshot: policy.inputCostPer1mMicro,
        outputCostPer1mMicroSnapshot: policy.outputCostPer1mMicro,
        latencyMs: endedAt.getTime() - startedAt.getTime(),
        status: "ok",
        measuredAt: endedAt,
        metaJson: safeJson({ taskScope, routingReason: reason, note: "token_usage_not_captured" }),
      });
    }

    const run = await db.query.runs.findFirst({ where: eq(runs.id, runId) });
    return c.json({ ok: true, run, selected: policy ? { ...toPublicPolicy(policy), routingReason: reason } : { routingReason: reason } }, 201);
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const safeMessage = raw.startsWith("missing_api_key_env:") ? "provider_auth_not_configured" : "run_execution_failed";
    const endedAt = now();
    await db.update(runs).set({ status: "failed", error: raw.slice(0, 2000), endedAt }).where(eq(runs.id, runId));
    await db
      .update(runState)
      .set({ phase: "failed", checkpointJson: safeJson({ stage: "failed", error: raw.slice(0, 2000) }), updatedAt: endedAt })
      .where(eq(runState.runId, runId));

    if (policy) {
      await db.insert(usageEvents).values({
        id: makeId("usage"),
        runId,
        agentId: resolved.agent.id,
        roleId: resolved.role.id,
        providerAccountId: policy.providerAccountId,
        modelId: policy.modelId,
        billingUnit: policy.providerKind === "local" ? "local_compute" : "request",
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costMicro: null,
        inputCostPer1mMicroSnapshot: policy.inputCostPer1mMicro,
        outputCostPer1mMicroSnapshot: policy.outputCostPer1mMicro,
        latencyMs: endedAt.getTime() - startedAt.getTime(),
        status: "error",
        measuredAt: endedAt,
        metaJson: safeJson({ taskScope, routingReason: reason, error: raw }),
      });
    }

    return c.json({ ok: false, error: "run_failed", runId, message: safeMessage }, 500);
  } finally {
    await session?.close().catch(() => undefined);
  }
});
