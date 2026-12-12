import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

export const budgets = sqliteTable(
  "budgets",
  {
    id: text("id").primaryKey(),
    scopeType: text("scope_type").notNull(), // global|role|agent|provider_account
    scopeId: text("scope_id"),
    period: text("period").notNull(), // daily|monthly|total
    limitTokens: integer("limit_tokens"),
    limitCostMicro: integer("limit_cost_micro"),
    limitRequests: integer("limit_requests"),
    actionOnLimit: text("action_on_limit").notNull().default("warn"), // warn|block|require_approval
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [index("budgets_scope_idx").on(table.scopeType, table.scopeId, table.isActive)],
);
