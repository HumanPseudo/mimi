import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tools = sqliteTable("tools", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
});
