import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { agents } from "./agents";
import { providerAccounts } from "./provider-accounts";
import { aiModels } from "./ai-models";

export const agentModelPolicies = sqliteTable(
  "agent_model_policies",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    providerAccountId: text("provider_account_id")
      .notNull()
      .references(() => providerAccounts.id),
    modelId: text("model_id")
      .notNull()
      .references(() => aiModels.id),
    priority: integer("priority").notNull(),
    taskScope: text("task_scope").notNull().default("default"),
    mode: text("mode").notNull().default("primary"), // primary|fallback|only
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    notes: text("notes"),
  },
  (table) => [
    uniqueIndex("agent_model_policies_unique_idx").on(
      table.agentId,
      table.taskScope,
      table.priority,
      table.providerAccountId,
      table.modelId,
    ),
  ],
);
