import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const providers = sqliteTable("providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // cloud|local
  baseUrl: text("base_url"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
});
