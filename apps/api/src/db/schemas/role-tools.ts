import { sqliteTable, text, primaryKey } from "drizzle-orm/sqlite-core";
import { roles } from "./roles";
import { tools } from "./tools";

export const roleTools = sqliteTable(
  "role_tools",
  {
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id),
    toolId: text("tool_id")
      .notNull()
      .references(() => tools.id),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.toolId] })],
);
