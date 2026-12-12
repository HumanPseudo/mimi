import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { providers } from "./providers";

export const providerAccounts = sqliteTable(
  "provider_accounts",
  {
    id: text("id").primaryKey(),
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    name: text("name").notNull(),
    billingType: text("billing_type").notNull(), // api_tokens|subscription|hybrid|free
    authRef: text("auth_ref"),
    status: text("status").notNull().default("active"), // active|exhausted|disabled
    monthlyCostMicro: integer("monthly_cost_micro"),
    resetDay: integer("reset_day"),
    metaJson: text("meta_json"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
  },
  (table) => [uniqueIndex("provider_accounts_provider_name_idx").on(table.providerId, table.name)],
);
