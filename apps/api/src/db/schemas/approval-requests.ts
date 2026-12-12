import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";
import { agents } from "./agents";
import { toolCalls } from "./tool-calls";

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    toolCallId: text("tool_call_id").references(() => toolCalls.id),
    kind: text("kind").notNull(), // tool_call|model_routing|budget_override
    status: text("status").notNull().default("pending"), // pending|approved|rejected|edited
    summary: text("summary").notNull(),
    payloadJson: text("payload_json"),
    resolutionNote: text("resolution_note"),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("approval_requests_run_status_idx").on(table.runId, table.status)],
);
