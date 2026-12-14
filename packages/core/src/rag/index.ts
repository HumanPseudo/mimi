import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { RagConfigSchema, type Account, type RagConfig } from "@harness/shared";
import { readJsonFile } from "../files";
import { finishRun, registerWorkspace, startRun, tables, type History } from "../history";
import { findSkill } from "../skills";
import { accountOverLimit, workspaceOverBudget } from "../usage";
import type { Workspace } from "../workspace";
import { chunkPages } from "./chunk";
import { isExcluded } from "../context/inventory";

export * from "./chunk";

/**
 * Flexible RAG (D7): .mimi/rag.json picks the sources and every step. The
 * index lives in .mimi/cache/rag.db (SQLite + FTS5) and is updated by file
 * hash: only what changed is extracted, chunked and embedded again.
 */

export const ragConfigPath = (ws: string) => join(ws, ".mimi", "rag.json");
export const hasRag = (ws: string) => existsSync(ragConfigPath(ws));
export function loadRagConfig(ws: string): RagConfig {
  if (!hasRag(ws)) throw new Error("rag_not_configured");
  return readJsonFile(ragConfigPath(ws), RagConfigSchema, {} as never);
}
const dbPath = (ws: string) => join(ws, ".mimi", "cache", "rag.db");

/** Where to send embeddings and with which key. Supplied by the session layer, which holds the keys. */
export type EmbedAccess = (accountName: string) => Promise<{ account: Account; baseUrl: string; key: string | null }>;

function openStore(ws: string) {
  mkdirSync(join(ws, ".mimi", "cache"), { recursive: true });
  const db = new Database(dbPath(ws), { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, chunks INTEGER NOT NULL, error TEXT, indexed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT NOT NULL, page INTEGER, heading TEXT, ord INTEGER NOT NULL, text TEXT NOT NULL, embedding BLOB);
    CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, heading, chunk_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
  `);
  return db;
}

const meta = (db: Database, key: string) => (db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
const setMeta = (db: Database, key: string, value: string) => db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);

function removeFile(db: Database, path: string) {
  db.query("DELETE FROM chunks_fts WHERE chunk_id IN (SELECT id FROM chunks WHERE path = ?)").run(path);
  db.query("DELETE FROM chunks WHERE path = ?").run(path);
  db.query("DELETE FROM files WHERE path = ?").run(path);
}

// --- Sources and extraction ---

const SKIP = /(^|\/)(node_modules|\.git|\.mimi)(\/|$)/;

/** `excluded`: the workspace's `exclude` (.mimi/config.json), which nothing in mimi reads. */
export function listSources(ws: string, config: RagConfig, excluded: string[] = []): string[] {
  const include = config.sources.filter((g) => !g.startsWith("!"));
  const exclude = config.sources.filter((g) => g.startsWith("!")).map((g) => new Bun.Glob(g.slice(1)));
  const files = new Set<string>();
  for (const pattern of include) {
    for (const f of new Bun.Glob(pattern).scanSync({ cwd: ws, onlyFiles: true, dot: false })) {
      const rel = f.split(sep).join("/");
      if (!SKIP.test(rel) && !exclude.some((g) => g.match(rel)) && !isExcluded(rel, excluded)) files.add(rel);
    }
  }
  return [...files].sort();
}

const TEXT_EXT = new Set(["md", "markdown", "txt", "rst", "org", "tex", "csv", "json", "yaml", "yml", "html", "htm", "srt", "vtt"]);

/** Pages of text. `\f` separates pages, as pdftotext and extractor scripts print them. */
function extract(ws: string, rel: string, config: RagConfig): { pages: string[]; paged: boolean } {
  const ext = extname(rel).slice(1).toLowerCase();
  const step = config.extract?.[ext] ?? (ext === "pdf" ? "pdftotext" : TEXT_EXT.has(ext) ? "text" : null);
  const file = join(ws, rel);
  if (!step) throw new Error(`sin extractor para .${ext} (añade "extract": { "${ext}": "<skill>" })`);
  if (step === "text") return { pages: [readFileSync(file, "utf8")], paged: false };
  let cmd: string;
  let args: string[];
  if (step === "pdftotext") {
    cmd = "pdftotext";
    args = ["-layout", "-enc", "UTF-8", file, "-"];
  } else {
    const skill = findSkill(step, ws);
    if (!skill?.run) throw new Error(`el extractor ${step} no es una skill con metadata.run`);
    cmd = normalize(join(skill.dir, skill.run));
    if (!cmd.startsWith(skill.dir + sep)) throw new Error("skill_script_outside_skill");
    args = [file];
  }
  const r = spawnSync(cmd, args, { cwd: ws, encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${step}: ${(r.error as NodeJS.ErrnoException).code === "ENOENT" ? "no está instalado" : r.error.message}`);
  if (r.status !== 0) throw new Error(`${step}: exit ${r.status} ${r.stderr.slice(0, 200)}`);
  const pages = r.stdout.split("\f");
  if (pages.length > 1 && !pages.at(-1)!.trim()) pages.pop();
  return { pages, paged: pages.length > 1 || ext === "pdf" };
}

// --- Embeddings ---

const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

function unit(v: number[]): Float32Array {
  const out = Float32Array.from(v);
  const norm = Math.hypot(...out) || 1;
  for (let i = 0; i < out.length; i += 1) out[i] /= norm;
  return out;
}

async function embedTexts(
  config: NonNullable<RagConfig["embed"]>,
  access: Awaited<ReturnType<EmbedAccess>>,
  texts: string[],
  kind: "passage" | "query",
): Promise<{ vectors: Float32Array[]; tokens: number }> {
  const res = await fetch(`${access.baseUrl.replace(/\/$/, "")}/embeddings`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(access.key ? { authorization: `Bearer ${access.key}` } : {}) },
    body: JSON.stringify({ model: config.model, input: texts, encoding_format: "float", ...(config.inputType ? { input_type: kind } : {}) }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => null)) as any;
  if (!res.ok || !Array.isArray(body?.data)) {
    throw new Error(`embeddings ${res.status}: ${String(body?.detail ?? body?.message ?? body?.error?.message ?? body?.error ?? "respuesta inválida").slice(0, 200)}`);
  }
  const vectors = [...body.data].sort((a: any, b: any) => a.index - b.index).map((d: any) => unit(d.embedding));
  return { vectors, tokens: body.usage?.total_tokens ?? body.usage?.prompt_tokens ?? 0 };
}

function recordEmbedUsage(history: History, runId: string | null, account: string, model: string, tokens: number) {
  history
    .insert(tables.usageEvents)
    .values({ id: `use_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`, runId, account, model, inputTokens: tokens, outputTokens: 0, costUsd: null, status: "ok", measuredAt: new Date() })
    .run();
}

/** Why this folder cannot use the embed account now, or null. */
function embedProblem(history: History, workspaceId: string, access: Awaited<ReturnType<EmbedAccess>>, name: string, localOnly: boolean): string | null {
  if (localOnly && !isLocalUrl(access.baseUrl)) return `localOnly: la cuenta de embeddings ${name} no es local`;
  return accountOverLimit(history, name, access.account) ?? workspaceOverBudget(history, workspaceId);
}

const isLocalUrl = (url: string) => {
  try {
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

// --- Index ---

export type IndexStats = { files: number; added: number; updated: number; removed: number; unchanged: number; failed: number; chunks: number; embedded: number };

/**
 * Brings .mimi/cache/rag.db up to date with rag.json and the files. Changed
 * chunking or extraction settings re-read everything; a changed embed model
 * re-embeds every chunk. Recorded as a run titled `index`.
 */
export async function indexWorkspace(opts: {
  history: History;
  workspace: Workspace;
  access?: EmbedAccess;
  full?: boolean;
  source?: "cli" | "api";
  onProgress?: (line: string) => void;
  onStart?: (runId: string) => void;
  signal?: AbortSignal;
}): Promise<{ runId: string; stats: IndexStats }> {
  const { history, workspace } = opts;
  const ws = workspace.path;
  const config = loadRagConfig(ws);
  const say = (line: string) => opts.onProgress?.(line + "\n");
  const workspaceId = registerWorkspace(history, workspace);
  const runId = startRun(history, { workspaceId, source: opts.source ?? "cli", title: "index", input: opts.full ? "--full" : "", localOnly: Boolean(workspace.config.localOnly) });
  opts.onStart?.(runId);
  const stats: IndexStats = { files: 0, added: 0, updated: 0, removed: 0, unchanged: 0, failed: 0, chunks: 0, embedded: 0 };
  const db = openStore(ws);
  try {
    const settings = JSON.stringify({ chunk: config.chunk, extract: config.extract ?? {} });
    if (opts.full || meta(db, "settings") !== settings) {
      if (meta(db, "settings") !== null) say("La configuración de extracción o troceado cambió: se reindexa todo.");
      db.exec("DELETE FROM chunks_fts; DELETE FROM chunks; DELETE FROM files;");
      setMeta(db, "settings", settings);
    }
    const embedKey = config.embed ? `${config.embed.account}/${config.embed.model}` : "";
    if ((meta(db, "embed") ?? "") !== embedKey) {
      db.exec("UPDATE chunks SET embedding = NULL");
      setMeta(db, "embed", embedKey);
    }

    const files = listSources(ws, config, workspace.config.exclude);
    stats.files = files.length;
    const known = new Map((db.query("SELECT path, hash FROM files").all() as Array<{ path: string; hash: string }>).map((r) => [r.path, r.hash]));
    for (const path of known.keys()) {
      if (!files.includes(path)) {
        removeFile(db, path);
        stats.removed += 1;
      }
    }

    const insertChunk = db.query("INSERT INTO chunks (path, page, heading, ord, text) VALUES (?, ?, ?, ?, ?) RETURNING id");
    const insertFts = db.query("INSERT INTO chunks_fts (text, heading, chunk_id) VALUES (?, ?, ?)");
    for (const rel of files) {
      if (opts.signal?.aborted) throw new Error("cancelled");
      const hash = createHash("sha256").update(readFileSync(join(ws, rel))).digest("hex");
      if (known.get(rel) === hash) {
        stats.unchanged += 1;
        continue;
      }
      try {
        const { pages, paged } = extract(ws, rel, config);
        const chunks = chunkPages(pages, { ...config.chunk, paged });
        db.transaction(() => {
          removeFile(db, rel);
          chunks.forEach((c, ord) => {
            const { id } = insertChunk.get(rel, c.page, c.heading, ord, c.text) as { id: number };
            insertFts.run(c.text, c.heading ?? "", id);
          });
          db.query("INSERT INTO files (path, hash, chunks, error, indexed_at) VALUES (?, ?, ?, NULL, ?)").run(rel, hash, chunks.length, Date.now());
        })();
        stats[known.has(rel) ? "updated" : "added"] += 1;
        stats.chunks += chunks.length;
        say(`${rel}: ${chunks.length} fragmentos`);
      } catch (error) {
        stats.failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        removeFile(db, rel);
        db.query("INSERT INTO files (path, hash, chunks, error, indexed_at) VALUES (?, ?, 0, ?, ?)").run(rel, hash, message, Date.now());
        say(`${rel}: ERROR ${message}`);
      }
    }

    if (config.embed) {
      if (!opts.access) throw new Error("embed_access_missing");
      const access = await opts.access(config.embed.account);
      const pending = db.query("SELECT id, text, heading FROM chunks WHERE embedding IS NULL ORDER BY id").all() as Array<{ id: number; text: string; heading: string | null }>;
      if (pending.length) say(`Embeddings: ${pending.length} fragmentos con ${embedKey}…`);
      const update = db.query("UPDATE chunks SET embedding = ? WHERE id = ?");
      for (let i = 0; i < pending.length; i += config.embed.batchSize) {
        if (opts.signal?.aborted) throw new Error("cancelled");
        const problem = embedProblem(history, workspaceId, access, config.embed.account, Boolean(workspace.config.localOnly));
        if (problem) throw new Error(problem);
        const batch = pending.slice(i, i + config.embed.batchSize);
        const { vectors, tokens } = await embedTexts(config.embed, access, batch.map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text)), "passage");
        db.transaction(() => batch.forEach((c, j) => update.run(toBlob(vectors[j]), c.id)))();
        recordEmbedUsage(history, runId, config.embed.account, config.embed.model, tokens);
        stats.embedded += batch.length;
      }
    }
    stats.chunks = (db.query("SELECT count(*) AS n FROM chunks").get() as { n: number }).n;
    setMeta(db, "indexed_at", String(Date.now()));
    const summary = `${stats.files} archivos: ${stats.added} nuevos, ${stats.updated} cambiados, ${stats.removed} quitados, ${stats.unchanged} sin cambios, ${stats.failed} con error · ${stats.chunks} fragmentos${config.embed ? ` · ${stats.embedded} embeddings nuevos` : ""}`;
    say(summary);
    finishRun(history, runId, { status: stats.failed ? "failed" : "done", output: summary, error: stats.failed ? `${stats.failed} archivos con error` : null });
    return { runId, stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finishRun(history, runId, { status: message === "cancelled" ? "cancelled" : "failed", error: message });
    throw error;
  } finally {
    db.close();
  }
}

export function ragStatus(ws: string) {
  if (!existsSync(dbPath(ws))) return { indexed: false as const };
  const db = openStore(ws);
  try {
    const count = (sql: string) => (db.query(sql).get() as { n: number }).n;
    return {
      indexed: true as const,
      files: count("SELECT count(*) AS n FROM files"),
      failed: db.query("SELECT path, error FROM files WHERE error IS NOT NULL ORDER BY path").all() as Array<{ path: string; error: string }>,
      chunks: count("SELECT count(*) AS n FROM chunks"),
      embedded: count("SELECT count(*) AS n FROM chunks WHERE embedding IS NOT NULL"),
      embed: meta(db, "embed") || null,
      indexedAt: Number(meta(db, "indexed_at") ?? 0) || null,
    };
  } finally {
    db.close();
  }
}

/** A source added, removed or modified since the last index: stat only, no file is read. */
export function ragStale(ws: string, excluded: string[] = []): boolean {
  if (!existsSync(dbPath(ws))) return true;
  const config = loadRagConfig(ws);
  const db = openStore(ws);
  try {
    const at = Number(meta(db, "indexed_at") ?? 0);
    const known = new Set((db.query("SELECT path FROM files").all() as Array<{ path: string }>).map((r) => r.path));
    const files = listSources(ws, config, excluded);
    return files.length !== known.size || files.some((f) => !known.has(f) || statSync(join(ws, f)).mtimeMs > at);
  } finally {
    db.close();
  }
}

// --- Search ---

export type SearchHit = { path: string; page: number | null; heading: string | null; text: string; score: number };

/** FTS5 query from free text: every word, any of them. */
const ftsQuery = (q: string) =>
  (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => w.length > 1)
    .map((w) => `"${w}"`)
    .join(" OR ");

const hitOf = (r: any, score: number): SearchHit => ({ path: r.path, page: r.page, heading: r.heading, text: r.text, score });

/**
 * grep: words, ranked by BM25 (no model). vector: cosine with the query's
 * embedding. hybrid: both lists fused by reciprocal rank. A localOnly session
 * with a cloud embed account, or an account over its limit, falls back to grep.
 */
export async function searchWorkspace(opts: {
  history: History;
  workspace: Workspace;
  query: string;
  topK?: number;
  mode?: RagConfig["retrieve"]["mode"];
  localOnly?: boolean;
  access?: EmbedAccess;
  runId?: string | null;
}): Promise<{ mode: string; hits: SearchHit[]; note: string | null }> {
  const ws = opts.workspace.path;
  if (!existsSync(dbPath(ws))) throw new Error("rag_not_indexed");
  const config = loadRagConfig(ws);
  const topK = opts.topK ?? config.retrieve.topK;
  let mode = opts.mode ?? config.retrieve.mode;
  let note: string | null = null;
  const db = openStore(ws);
  try {
    let queryVector: Float32Array | null = null;
    if (mode !== "grep") {
      const problem = !config.embed ? "rag.json no tiene embed" : !opts.access ? "sin acceso a la cuenta de embeddings" : null;
      let access: Awaited<ReturnType<EmbedAccess>> | null = null;
      let why = problem;
      if (!why) {
        try {
          access = await opts.access!(config.embed!.account);
          why = embedProblem(opts.history, registerWorkspace(opts.history, opts.workspace), access, config.embed!.account, Boolean(opts.localOnly));
        } catch (error) {
          why = error instanceof Error ? error.message : String(error);
        }
      }
      if (!why && meta(db, "embed") !== `${config.embed!.account}/${config.embed!.model}`) why = "el índice no tiene embeddings de ese modelo (mimi index)";
      if (why) {
        note = `búsqueda por palabras en lugar de ${mode}: ${why}`;
        mode = "grep";
      } else {
        const { vectors, tokens } = await embedTexts(config.embed!, access!, [opts.query], "query");
        recordEmbedUsage(opts.history, opts.runId ?? null, config.embed!.account, config.embed!.model, tokens);
        queryVector = vectors[0];
      }
    }

    const pool = mode === "hybrid" ? Math.max(50, topK * 5) : topK;
    const lexical = (): SearchHit[] => {
      const q = ftsQuery(opts.query);
      if (!q) return [];
      return (
        db
          .query(
            `SELECT c.path, c.page, c.heading, c.text, bm25(chunks_fts) AS rank FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.chunk_id
             WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ?`,
          )
          .all(q, pool) as any[]
      ).map((r) => hitOf(r, -r.rank));
    };
    const semantic = (): SearchHit[] => {
      const rows = db.query("SELECT path, page, heading, text, embedding FROM chunks WHERE embedding IS NOT NULL").all() as any[];
      return rows
        .map((r) => {
          const v = fromBlob(r.embedding);
          let dot = 0;
          for (let i = 0; i < v.length; i += 1) dot += v[i] * queryVector![i];
          return hitOf(r, dot);
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, pool);
    };

    let hits: SearchHit[];
    if (mode === "grep") hits = lexical();
    else if (mode === "vector") hits = semantic();
    else {
      // Reciprocal rank fusion: robust to the different score scales of BM25 and cosine.
      const fused = new Map<string, SearchHit>();
      const add = (list: SearchHit[]) =>
        list.forEach((h, rank) => {
          const key = `${h.path}\u0000${h.page}\u0000${h.text.slice(0, 80)}`;
          const prev = fused.get(key);
          fused.set(key, { ...h, score: (prev?.score ?? 0) + 1 / (60 + rank + 1) });
        });
      add(lexical());
      add(semantic());
      hits = [...fused.values()].sort((a, b) => b.score - a.score);
    }
    return { mode, hits: hits.slice(0, topK), note };
  } finally {
    db.close();
  }
}

/** How a hit is cited: `refs/paper.pdf, p. 3 · §Methods`. */
export const citation = (h: Pick<SearchHit, "path" | "page" | "heading">) => `${h.path}${h.page ? `, p. ${h.page}` : ""}${h.heading ? ` · §${h.heading}` : ""}`;
