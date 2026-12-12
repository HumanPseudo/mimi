import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { providers } from "./providers";

export const aiModels = sqliteTable(
  "ai_models",
  {
    id: text("id").primaryKey(),
    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id),
    modelKey: text("model_key").notNull(),
    displayName: text("display_name").notNull(),
    isUncensored: integer("is_uncensored", { mode: "boolean" }).notNull().default(false),
    tagsJson: text("tags_json"),
    inputCostPer1mMicro: integer("input_cost_per_1m_micro"),
    outputCostPer1mMicro: integer("output_cost_per_1m_micro"),
    contextWindow: integer("context_window"),
    supportsTools: integer("supports_tools", { mode: "boolean" }).notNull().default(true),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [uniqueIndex("ai_models_provider_model_key_idx").on(table.providerId, table.modelKey)],
);
