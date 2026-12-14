import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { redactText } from "../redact";
import { isExcluded, type Inventory } from "./inventory";

export const MAX_CONTEXT_BYTES = 16_000;

export type CheckResult = {
  ok: boolean;
  /** Each one is a line the agent (or the user) can act on. */
  problems: string[];
  /** Hints, not failures: parts of the folder the text does not mention. */
  notes: string[];
  citations: number;
};

// Things that look like key material, even if mimi never handed them out.
const KEY_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{20,}/,
  /\bnvapi-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, // JWT
];

const CMD_START = /^(npm|pnpm|yarn|bun|npx|make|python3?|pytest|poetry|uv|go|cargo|dotnet|bundle|rake|rails|mvn|\.\/gradlew|gradle|composer|php|cmake|docker|\.\/[\w./-]+|bash|sh)\b/;

/** `path`, `path:12` and `path:12-20` in backticks; bare words and URLs are not paths. */
function codeSpans(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim());
}

const looksLikePath = (s: string) =>
  !/\s/.test(s) && !/^[a-z]+:\/\//i.test(s) && !s.startsWith("-") && !/[*?{}<>|$]/.test(s) && (s.includes("/") || /\.[A-Za-z0-9]{1,6}(:\d+(-\d+)?)?$/.test(s)) && !/^\d/.test(s);

/**
 * Checks a context text (a draft AGENTS.md, or the one in place) against the
 * folder: cited paths and lines exist, commands are declared by a manifest or
 * exist as scripts, no secret leaks, and it stays short. No model involved.
 */
export function checkContext(ws: string, text: string, inv: Inventory): CheckResult {
  const problems: string[] = [];
  const notes: string[] = [];
  let citations = 0;

  if (Buffer.byteLength(text) > MAX_CONTEXT_BYTES) problems.push(`demasiado largo: ${Buffer.byteLength(text)} bytes (máximo ${MAX_CONTEXT_BYTES}); resume`);
  if ((text.match(/^## /gm) ?? []).length < 2) problems.push("faltan secciones: usa encabezados ## (propósito, estructura, comandos, qué no tocar…)");
  if (redactText(text) !== text) problems.push("contiene el valor de un secreto conocido: quítalo");
  for (const re of KEY_PATTERNS) if (re.test(text)) problems.push(`parece contener una clave (${re.source.slice(0, 24)}…): quítala`);

  const hidden = [...inv.sensitive, ...inv.personal];
  const declared = new Set(inv.manifests.flatMap((m) => Object.values(m.commands)).map((c) => c.replace(/^cd \S+ && /, "")));
  const scripts = new Map(inv.manifests.filter((m) => m.type === "node").flatMap((m) => Object.keys(m.commands).map((k) => [k, m.path] as const)));
  const makeTargets = new Set(inv.manifests.filter((m) => m.type === "make").flatMap((m) => Object.keys(m.commands)));

  for (const span of new Set(codeSpans(text))) {
    if (CMD_START.test(span)) {
      const script = span.match(/^(?:npm run|pnpm(?: run)?|yarn(?: run)?|bun run)\s+([\w:.-]+)/)?.[1];
      const target = span.match(/^make\s+([\w.-]+)/)?.[1];
      const file = span.match(/^(?:bash |sh |python3? )?(\.?\/?[\w./-]+\.(?:sh|py|ts|js|rb))\b/)?.[1];
      if (script && !scripts.has(script) && !declared.has(span)) problems.push(`comando \`${span}\`: no hay script "${script}" en ningún package.json`);
      else if (target && !makeTargets.has(target)) problems.push(`comando \`${span}\`: no hay objetivo "${target}" en el Makefile`);
      else if (file && !existsSync(resolve(ws, file))) problems.push(`comando \`${span}\`: no existe ${file}`);
      continue;
    }
    if (!looksLikePath(span)) continue;
    const m = span.match(/^(.+?)(?::(\d+)(?:-(\d+))?)?$/)!;
    const rel = m[1].replace(/^\.\//, "").replace(/\/$/, "");
    if (m[2]) citations += 1;
    if (isExcluded(rel, hidden)) {
      problems.push(`\`${rel}\` es un archivo sensible o personal: se puede nombrar como "no tocar", pero no citar su contenido`);
      continue;
    }
    // A path may be relative to the folder or to a parent (an umbrella's shared files).
    const path = [join(ws, rel), resolve(ws, rel)].find((p) => existsSync(p));
    if (!path) {
      if (/^[\w.-]+\.(md|json|ts|js|py|sh|tsv|toml|ya?ml|rpp)$/i.test(rel) || rel.includes("/")) problems.push(`ruta \`${rel}\` no existe`);
      continue;
    }
    if (m[2] && statSync(path).isFile()) {
      const lines = readFileSync(path, "utf8").split("\n").length;
      const last = Number(m[3] ?? m[2]);
      if (last > lines) problems.push(`cita \`${span}\`: ${rel} tiene ${lines} líneas`);
    }
  }

  // Drift hints: top folders and declared commands the text never mentions.
  for (const d of inv.files.topDirs) if (!text.includes(d)) notes.push(`no menciona la carpeta ${d}/`);
  for (const [name, path] of scripts) if (!text.includes(name)) notes.push(`no menciona el script "${name}" de ${path}`);
  return { ok: problems.length === 0, problems, notes, citations };
}
