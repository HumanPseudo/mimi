import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const knowledgeSources = sqliteTable("knowledge_sources", {
  id: text("id").primaryKey(),
  scopeType: text("scope_type").notNull(), // global|role|agent
  scopeId: text("scope_id"),
  name: text("name").notNull(),
  sourceType: text("source_type").notNull(), // file|dir|url|note|manual
  uri: text("uri"),
  status: text("status").notNull().default("active"), // active|disabled|indexed|error
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});
