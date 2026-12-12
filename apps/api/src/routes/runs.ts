import { Hono } from "hono";
import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { runs, messages, toolCalls, usageEvents, runState } from "../db/schema";
import { makeId } from "../lib/ids";
import { pickModelPolicy, resolveAgent, toPublicPolicy } from "../lib/agent-runtime";
import { createHarnessSession } from "@harness/pi-adapter";

type RunBody = {
  agentId?: string;
  input?: string;
  taskScope?: string;
  title?: string;
};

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
  const rows = await db.select().from(runs).orderBy(desc(runs.startedAt)).limit(50);
  return c.json({ ok: true, runs: rows });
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
  const agentId = typeof body.agentId === "string" ? body.agentId : "";
  const input = typeof body.input === "string" ? body.input.trim() : "";
  const taskScope = typeof body.taskScope === "string" && body.taskScope.trim() ? body.taskScope.trim() : "default";
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : null;

  if (!agentId) return c.json({ ok: false, error: "agentId_required" }, 400);
  if (!input) return c.json({ ok: false, error: "input_required" }, 400);
  if (input.length > 20000) return c.json({ ok: false, error: "input_too_large" }, 413);

  const resolved = await resolveAgent(agentId);
  if (!resolved) return c.json({ ok: false, error: "agent_not_found" }, 404);
  if (resolved.agent.status !== "active") return c.json({ ok: false, error: "agent_not_active" }, 409);

  const { policy, reason } = pickModelPolicy(resolved.routing, taskScope);
  const allowedTools = resolved.tools.filter((t) => t.enabled).map((t) => t.name);

  const runId = makeId("run");
  const startedAt = new Date();
  const now = () => new Date();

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
    startedAt,
    metaJson: safeJson({
      taskScope,
      toolSource: resolved.toolSource,
      effective: resolved.effective,
      selectedPolicyId: policy?.id ?? null,
    }),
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

  try {
    const session = await createHarnessSession({
      allowedTools,
      systemPrompt: resolved.effective.systemPrompt,
      memoryScope: resolved.effective.memoryScope,
      model: policy
        ? {
            providerName: policy.providerName,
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
    });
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
            const toolName = String((part as any).name ?? (part as any).toolName ?? "unknown");
            const key = String((part as any).toolCallId ?? "");
            const existing = key ? persistedToolCallIds.get(key) : undefined;
            const isError = Boolean((part as any).isError);
            if (existing) {
              await db
                .update(toolCalls)
                .set({
                  status: isError ? "error" : "ok",
                  resultJson: safeJson((part as any).content ?? part),
                  error: isError ? extractTextContent((part as any).content) || "tool_error" : null,
                  durationMs: null,
                })
                .where(eq(toolCalls.id, existing));
            } else {
              await db.insert(toolCalls).values({
                id: makeId("tc"),
                runId,
                agentId: resolved.agent.id,
                toolName,
                resultJson: safeJson((part as any).content ?? part),
                status: isError ? "error" : "ok",
                error: isError ? extractTextContent((part as any).content) || "tool_error" : null,
                startedAt: now(),
              });
            }
          }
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
  }
});
