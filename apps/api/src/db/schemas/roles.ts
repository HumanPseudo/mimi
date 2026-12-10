import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const roles = sqliteTable("roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  allowedTools: text("allowed_tools", { mode: "json" }).$type<string[]>().notNull(),
  tokenBudget: integer("token_budget"),
  systemPrompt: text("system_prompt"),
});
