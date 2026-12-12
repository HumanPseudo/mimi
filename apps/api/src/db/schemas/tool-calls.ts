import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";
import { agents } from "./agents";
import { tools } from "./tools";

export const toolCalls = sqliteTable(
  "tool_calls",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    toolId: text("tool_id").references(() => tools.id),
    toolName: text("tool_name").notNull(),
    argsJson: text("args_json"),
    resultJson: text("result_json"),
    status: text("status").notNull().default("pending"), // pending|running|ok|error|blocked|cancelled
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    durationMs: integer("duration_ms"),
  },
  (table) => [index("tool_calls_run_id_idx").on(table.runId)],
);
