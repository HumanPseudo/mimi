import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    seq: integer("seq").notNull(),
    role: text("role").notNull(), // system|user|assistant|tool
    content: text("content"),
    contentJson: text("content_json"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("messages_run_seq_idx").on(table.runId, table.seq)],
);
