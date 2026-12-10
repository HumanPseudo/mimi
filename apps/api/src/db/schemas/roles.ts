import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const roles = sqliteTable("roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  tokenBudget: integer("token_budget"),
  systemPrompt: text("system_prompt"),
  memoryScope: text("memory_scope"),
});
