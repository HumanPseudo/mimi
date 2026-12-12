import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const tools = sqliteTable("tools", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
  inputSchemaJson: text("input_schema_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
});
