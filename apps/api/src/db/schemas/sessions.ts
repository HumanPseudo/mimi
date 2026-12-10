import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { roles } from "./roles";

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  roleId: text("role_id")
    .notNull()
    .references(() => roles.id),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  tokensUsed: integer("tokens_used"),
  memoryRetrieved: integer("memory_retrieved", { mode: "boolean" })
    .notNull()
    .default(false),
});
