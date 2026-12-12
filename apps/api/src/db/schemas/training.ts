import { sqliteTable, text, integer, primaryKey } from "drizzle-orm/sqlite-core";
import { runs } from "./runs";
import { agents } from "./agents";
import { roles } from "./roles";
import { aiModels } from "./ai-models";
import { messages } from "./messages";
import { toolCalls } from "./tool-calls";

export const trainingSamples = sqliteTable("training_samples", {
  id: text("id").primaryKey(),
  runId: text("run_id").references(() => runs.id),
  agentId: text("agent_id").references(() => agents.id),
  roleId: text("role_id").references(() => roles.id),
  sourceModelId: text("source_model_id").references(() => aiModels.id),
  sourceMessageId: text("source_message_id").references(() => messages.id),
  sourceToolCallId: text("source_tool_call_id").references(() => toolCalls.id),
  taskScope: text("task_scope"),
  inputJson: text("input_json").notNull(),
  outputJson: text("output_json").notNull(),
  expectedJson: text("expected_json"),
  qualityScore: integer("quality_score"),
  labelStatus: text("label_status").notNull().default("pending"), // pending|approved|rejected
  redactionStatus: text("redaction_status").notNull().default("none"), // none|required|redacted
  notes: text("notes"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
});

export const trainingDatasets = sqliteTable("training_datasets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // sft|distillation|dpo|eval
  targetModelId: text("target_model_id").references(() => aiModels.id),
  status: text("status").notNull().default("draft"), // draft|ready|exported|archived
  filtersJson: text("filters_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

export const trainingDatasetItems = sqliteTable(
  "training_dataset_items",
  {
    datasetId: text("dataset_id")
      .notNull()
      .references(() => trainingDatasets.id),
    sampleId: text("sample_id")
      .notNull()
      .references(() => trainingSamples.id),
    split: text("split").notNull().default("train"), // train|val|test
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.datasetId, table.sampleId] })],
);

export const trainingExports = sqliteTable("training_exports", {
  id: text("id").primaryKey(),
  datasetId: text("dataset_id")
    .notNull()
    .references(() => trainingDatasets.id),
  format: text("format").notNull(), // jsonl|parquet|csv
  uri: text("uri").notNull(),
  rowCount: integer("row_count"),
  filterSnapshotJson: text("filter_snapshot_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
});
