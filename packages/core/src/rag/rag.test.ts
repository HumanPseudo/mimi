import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHistory, tables } from "../history";
import { chunkPages, splitFixed } from "./chunk";
import { citation, indexWorkspace, listSources, ragStatus, searchWorkspace, type EmbedAccess } from "./index";

describe("chunking", () => {
  test("fixed windows overlap and stay under the limit", () => {
    const text = Array.from({ length: 200 }, (_, i) => `palabra${i}`).join(" ");
    const parts = splitFixed(text, 100, 20);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join(" ")).toContain("palabra199");
    expect(parts[1].startsWith(parts[0].slice(-10).trim().split(" ").pop()!) || parts[1].includes(parts[0].slice(-8))).toBe(true);
  });

  test("markdown headings carry across pages and keep the page", () => {
    const chunks = chunkPages(["# Intro\nuno\n## Método\ndos", "sigue el método\n# Final\ntres"], { strategy: "markdown-headings", maxTokens: 800, overlap: 0, paged: true });
    expect(chunks.map((c) => [c.page, c.heading])).toEqual([
      [1, "Intro"],
      [1, "Método"],
      [2, "Método"],
      [2, "Final"],
    ]);
  });

  test("page strategy: one chunk per page; text files have no page", () => {
    expect(chunkPages(["a", "b"], { strategy: "page", maxTokens: 800, overlap: 0, paged: true }).map((c) => c.page)).toEqual([1, 2]);
    expect(chunkPages(["a"], { strategy: "page", maxTokens: 800, overlap: 0, paged: false })[0].page).toBeNull();
  });
});

function folder() {
  const ws = mkdtempSync(join(tmpdir(), "mimi-rag-"));
  mkdirSync(join(ws, "notas"), { recursive: true });
  mkdirSync(join(ws, "borradores"), { recursive: true });
  mkdirSync(join(ws, "node_modules", "x"), { recursive: true });
  writeFileSync(join(ws, "notas", "a.md"), "# Fotosíntesis\nLas plantas convierten la luz en energía química.\n# Mitosis\nLa célula se divide en dos.");
  writeFileSync(join(ws, "notas", "b.md"), "# Volcanes\nEl magma asciende por la chimenea.");
  writeFileSync(join(ws, "borradores", "c.md"), "# Borrador\nfotosíntesis sin terminar");
  writeFileSync(join(ws, "node_modules", "x", "d.md"), "fotosíntesis de una dependencia");
  writeFileSync(join(ws, "notas", "e.xyz"), "formato raro");
  mkdirSync(join(ws, ".mimi"));
  const config = (extra = {}) => writeFileSync(join(ws, ".mimi", "rag.json"), JSON.stringify({ sources: ["**/*.md", "notas/*.xyz", "!borradores/**"], ...extra }));
  config();
  return { ws, workspace: { path: ws, name: "w", config: {} }, config };
}

// A fake embeddings endpoint: one dimension per topic word, so "plantas y luz" lands near photosynthesis.
const TOPICS = ["luz", "célula", "magma"];
const fakeAccess: EmbedAccess = async () => ({ account: { provider: "x", auth: "none" }, baseUrl: "http://fake.local/v1", key: null });
const fakeFetch = (async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  const data = body.input.map((t: string, index: number) => ({ index, embedding: [...TOPICS.map((w) => (t.toLowerCase().includes(w) ? 1 : 0)), 0.01] }));
  return new Response(JSON.stringify({ data, usage: { total_tokens: body.input.length * 5 } }));
}) as typeof fetch;

describe("index and search", () => {
  test("sources honour excludes, hidden folders and node_modules", () => {
    const { ws } = folder();
    expect(listSources(ws, { sources: ["**/*.md", "!borradores/**"] } as any)).toEqual(["notas/a.md", "notas/b.md"]);
  });

  test("incremental index, grep search with provenance, removed files", async () => {
    const { ws, workspace } = folder();
    const history = openHistory(":memory:");
    const first = await indexWorkspace({ history, workspace });
    expect(first.stats).toMatchObject({ files: 3, added: 2, failed: 1, chunks: 3 });
    expect(ragStatus(ws)).toMatchObject({ indexed: true, files: 3, chunks: 3 });

    const again = await indexWorkspace({ history, workspace });
    expect(again.stats).toMatchObject({ unchanged: 3, added: 0, updated: 0 });

    writeFileSync(join(ws, "notas", "b.md"), "# Volcanes\nEl magma asciende y forma lava.");
    rmSync(join(ws, "notas", "a.md"));
    const third = await indexWorkspace({ history, workspace });
    expect(third.stats).toMatchObject({ updated: 1, removed: 1 });

    const r = await searchWorkspace({ history, workspace, query: "¿qué es la lava?" });
    expect(r.mode).toBe("grep");
    expect(r.hits[0]).toMatchObject({ path: "notas/b.md", heading: "Volcanes" });
    expect(citation(r.hits[0])).toBe("notas/b.md · §Volcanes");
    expect(history.select().from(tables.runs).all().map((x) => x.title)).toEqual(["index", "index", "index"]);
  });

  test("hybrid: embeddings at index time, the query embedded, falls back to grep when localOnly", async () => {
    const { workspace, config } = folder();
    config({ embed: { account: "local", model: "m", batchSize: 2 }, retrieve: { mode: "hybrid", topK: 2 } });
    const history = openHistory(":memory:");
    const original = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    try {
      const { stats } = await indexWorkspace({ history, workspace, access: fakeAccess });
      expect(stats.embedded).toBe(3);
      const r = await searchWorkspace({ history, workspace, query: "luz", access: fakeAccess });
      expect(r.mode).toBe("hybrid");
      expect(r.hits[0].heading).toBe("Fotosíntesis");
      const local = await searchWorkspace({ history, workspace, query: "magma", access: fakeAccess, localOnly: true });
      expect(local.mode).toBe("grep");
      expect(local.note).toContain("localOnly");
      expect(history.select().from(tables.usageEvents).all().reduce((n, u) => n + u.inputTokens, 0)).toBe(20);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("input passages fit the model", () => {
  test("only what fits a share of the context window, at least the first one", async () => {
    const { fitPassages } = await import("../session");
    const p = ["a".repeat(4000), "b".repeat(4000), "c".repeat(4000)];
    expect(fitPassages(p, undefined)).toHaveLength(3);
    expect(fitPassages(p, 16384)).toHaveLength(2); // 0.2 × 16384 × 3 ≈ 9830 characters
    const one = fitPassages(p, 2000); // 1200 characters: the first one, cut
    expect(one).toHaveLength(1);
    expect(one[0].length).toBe(1201);
  });
});
