/**
 * Chunking: no model, no tokens. A document arrives as pages (a PDF's pages,
 * or one page for a text file); every chunk keeps its page and the heading it
 * falls under, so the agent can cite them.
 */

export type ChunkStrategy = "fixed" | "markdown-headings" | "page";
export type Chunk = { page: number | null; heading: string | null; text: string };

/** Rough and model-independent: about four characters per token. */
const CHARS_PER_TOKEN = 4;

/** Windows of at most `max` characters, `overlap` repeated, cut at a line or word break when one is near. */
export function splitFixed(text: string, max: number, overlap: number): string[] {
  const out: string[] = [];
  const ov = Math.min(overlap, Math.floor(max / 2));
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + max);
    if (end < text.length) {
      const window = text.slice(start, end);
      const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
      if (cut > max * 0.6) end = start + cut;
    }
    const piece = text.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end >= text.length) break;
    start = end - ov > start ? end - ov : end;
  }
  return out;
}

export function chunkPages(
  pages: string[],
  opts: { strategy: ChunkStrategy; maxTokens: number; overlap: number; paged: boolean },
): Chunk[] {
  const max = opts.maxTokens * CHARS_PER_TOKEN;
  const overlap = opts.overlap * CHARS_PER_TOKEN;
  const chunks: Chunk[] = [];
  let heading: string | null = null;

  pages.forEach((pageText, i) => {
    const page = opts.paged ? i + 1 : null;
    const push = (text: string) => {
      for (const piece of splitFixed(text, max, overlap)) chunks.push({ page, heading, text: piece });
    };
    if (opts.strategy !== "markdown-headings") return push(pageText);

    // A heading starts a section; a section longer than max is split.
    let section: string[] = [];
    const flush = () => {
      if (section.join("").trim()) push(section.join("\n"));
      section = [];
    };
    for (const line of pageText.split("\n")) {
      const m = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
      if (m) {
        flush();
        heading = m[1];
      }
      section.push(line);
    }
    flush();
  });
  return chunks;
}
