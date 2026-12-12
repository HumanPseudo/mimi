import { sqliteTable, text, integer, primaryKey } from "drizzle-orm/sqlite-core";
import { agents } from "./agents";
import { tools } from "./tools";

export const agentTools = sqliteTable(
  "agent_tools",
  {
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    toolId: text("tool_id")
      .notNull()
      .references(() => tools.id),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    approvalMode: text("approval_mode").notNull().default("never"), // never|on_risky|always
  },
  (table) => [primaryKey({ columns: [table.agentId, table.toolId] })],
);
