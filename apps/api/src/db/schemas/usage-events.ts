import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";
import { agents } from "./agents";
import { roles } from "./roles";
import { providerAccounts } from "./provider-accounts";
import { aiModels } from "./ai-models";

export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").references(() => runs.id),
    agentId: text("agent_id").references(() => agents.id),
    roleId: text("role_id").references(() => roles.id),
    providerAccountId: text("provider_account_id")
      .notNull()
      .references(() => providerAccounts.id),
    modelId: text("model_id").references(() => aiModels.id),
    requestId: text("request_id"),
    billingUnit: text("billing_unit").notNull(), // token|request|subscription_quota|local_compute
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    costMicro: integer("cost_micro"),
    inputCostPer1mMicroSnapshot: integer("input_cost_per_1m_micro_snapshot"),
    outputCostPer1mMicroSnapshot: integer("output_cost_per_1m_micro_snapshot"),
    latencyMs: integer("latency_ms"),
    status: text("status").notNull().default("ok"),
    measuredAt: integer("measured_at", { mode: "timestamp_ms" }).notNull(),
    metaJson: text("meta_json"),
  },
  (table) => [
    index("usage_events_account_measured_idx").on(table.providerAccountId, table.measuredAt),
    index("usage_events_agent_measured_idx").on(table.agentId, table.measuredAt),
  ],
);
