import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";

export const runState = sqliteTable("run_state", {
  runId: text("run_id")
    .primaryKey()
    .references(() => runs.id),
  phase: text("phase"),
  lastMessageSeq: integer("last_message_seq"),
  checkpointJson: text("checkpoint_json"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
