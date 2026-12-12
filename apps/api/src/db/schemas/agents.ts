import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { roles } from "./roles";

export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"), // active|paused|archived
    systemPrompt: text("system_prompt"),
    tokenBudget: integer("token_budget"),
    memoryScope: text("memory_scope"),
    maxSteps: integer("max_steps"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("agents_role_id_idx").on(table.roleId)],
);
