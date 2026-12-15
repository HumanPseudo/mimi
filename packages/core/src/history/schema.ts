import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Configuration lives in files (D4). These tables hold only what happened, so
// agents, accounts and models are plain names, not foreign keys.

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  path: text("path").notNull().unique(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  lastOpenedAt: integer("last_opened_at", { mode: "timestamp_ms" }).notNull(),
});

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    source: text("source").notNull(), // cli | api
    agent: text("agent"),
    account: text("account"),
    model: text("model"),
    routingReason: text("routing_reason"),
    localOnly: integer("local_only", { mode: "boolean" }).notNull().default(false),
    status: text("status").notNull(), // running | done | failed | cancelled
    title: text("title"),
    input: text("input"),
    output: text("output"),
    parentRunId: text("parent_run_id"),
    targetScope: text("target_scope"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    error: text("error"),
    metaJson: text("meta_json"),
  },
  (t) => [index("runs_workspace_started_idx").on(t.workspaceId, t.startedAt), index("runs_parent_idx").on(t.parentRunId)],
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull().references(() => runs.id),
    seq: integer("seq").notNull(),
    role: text("role").notNull(), // user | assistant | toolResult | …
    content: text("content"),
    contentJson: text("content_json"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("messages_run_seq_idx").on(t.runId, t.seq)],
);

export const toolCalls = sqliteTable(
  "tool_calls",
  {
    id: text("id").primaryKey(), // ours: the provider's call id repeats across runs
    runId: text("run_id").notNull().references(() => runs.id),
    toolName: text("tool_name").notNull(),
    argsJson: text("args_json"),
    resultJson: text("result_json"),
    status: text("status").notNull(), // running | ok | error
    durationMs: integer("duration_ms"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("tool_calls_run_idx").on(t.runId)],
);

export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").references(() => runs.id),
    account: text("account").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: real("cost_usd"),
    status: text("status").notNull(), // ok | error
    measuredAt: integer("measured_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("usage_events_account_measured_idx").on(t.account, t.measuredAt)],
);

export const secretAccessLog = sqliteTable("secret_access_log", {
  id: text("id").primaryKey(),
  secret: text("secret").notNull(),
  runId: text("run_id"),
  accessedAt: integer("accessed_at", { mode: "timestamp_ms" }).notNull(),
});

/** Monthly budget of a workspace. In SQLite, not in .mimi/: the agent can write the project folder. */
export const budgets = sqliteTable("budgets", {
  workspaceId: text("workspace_id").primaryKey().references(() => workspaces.id),
  monthlyUsd: real("monthly_usd"),
  monthlyTokens: integer("monthly_tokens"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** Tool calls that waited for a decision outside a terminal (dashboard, API). */
export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").references(() => runs.id),
    toolName: text("tool_name").notNull(),
    argsJson: text("args_json"),
    reason: text("reason"),
    status: text("status").notNull(), // pending | approved | denied | expired
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("approval_requests_status_idx").on(t.status)],
);
