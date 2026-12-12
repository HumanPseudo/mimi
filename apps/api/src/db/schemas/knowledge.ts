import { sqliteTable, text, integer, real, blob, primaryKey } from "drizzle-orm/sqlite-core";
import { knowledgeSources } from "./knowledge-sources";
import { aiModels } from "./ai-models";
import { runs } from "./runs";
import { agents } from "./agents";

export const knowledgeDocuments = sqliteTable("knowledge_documents", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => knowledgeSources.id),
  title: text("title"),
  uri: text("uri"),
  contentHash: text("content_hash").notNull(),
  mimeType: text("mime_type"),
  version: integer("version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

export const knowledgeChunks = sqliteTable("knowledge_chunks", {
  id: text("id").primaryKey(),
  documentId: text("document_id")
    .notNull()
    .references(() => knowledgeDocuments.id),
  chunkIndex: integer("chunk_index").notNull(),
  content: text("content").notNull(),
  chunkHash: text("chunk_hash").notNull(),
  tokenCount: integer("token_count"),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
});

export const knowledgeEmbeddings = sqliteTable(
  "knowledge_embeddings",
  {
    chunkId: text("chunk_id")
      .notNull()
      .references(() => knowledgeChunks.id),
    modelId: text("model_id")
      .notNull()
      .references(() => aiModels.id),
    dimensions: integer("dimensions").notNull(),
    vector: blob("vector"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.chunkId, table.modelId] })],
);

export const retrievals = sqliteTable("retrievals", {
  id: text("id").primaryKey(),
  runId: text("run_id").references(() => runs.id),
  agentId: text("agent_id").references(() => agents.id),
  queryText: text("query_text").notNull(),
  topK: integer("top_k").notNull().default(5),
  filtersJson: text("filters_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
});

export const retrievalHits = sqliteTable(
  "retrieval_hits",
  {
    retrievalId: text("retrieval_id")
      .notNull()
      .references(() => retrievals.id),
    chunkId: text("chunk_id")
      .notNull()
      .references(() => knowledgeChunks.id),
    rank: integer("rank").notNull(),
    score: real("score").notNull(),
    citationJson: text("citation_json"),
  },
  (table) => [primaryKey({ columns: [table.retrievalId, table.chunkId] })],
);
