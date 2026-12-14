import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { agents } from "./agents";
import { roles } from "./roles";
import { providerAccounts } from "./provider-accounts";
import { aiModels } from "./ai-models";

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id),
    status: text("status").notNull().default("queued"), // queued|running|waiting_approval|done|failed|cancelled
    title: text("title"),
    input: text("input"),
    output: text("output"),
    providerAccountId: text("provider_account_id").references(() => providerAccounts.id),
    modelId: text("model_id").references(() => aiModels.id),
    routingReason: text("routing_reason"),
    targetScope: text("target_scope"),
    parentRunId: text("parent_run_id"),
    project: text("project"), // folder name under MIMI_PROJECTS_ROOT
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    error: text("error"),
    metaJson: text("meta_json"),
  },
  (table) => [
    index("runs_agent_started_idx").on(table.agentId, table.startedAt),
    index("runs_status_idx").on(table.status),
    index("runs_parent_run_id_idx").on(table.parentRunId),
    index("runs_project_started_idx").on(table.project, table.startedAt),
  ],
);
