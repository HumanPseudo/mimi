import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { textOf } from "./history";

export type RunOutcome = { status: "done" | "failed" | "cancelled"; error: string | null; output: string };

type Msg = { role?: string; stopReason?: string; errorMessage?: string; content?: unknown };

/** An error with its detail: a SessionError lists each account and why it was skipped. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const detail = (error as { detail?: unknown } | null)?.detail;
  const why = Array.isArray(detail) ? detail.map((d: { ref?: string; why?: string }) => `${d.ref}: ${d.why}`).join("; ") : detail ? String(detail) : "";
  return why ? `${message} (${why})` : message;
}

/**
 * How a session's last turn ended. A provider error (401, 503…) is a failure
 * even when the process exits 0: Pi's TUI reports it and keeps going.
 */
export function runOutcome(messages: readonly unknown[], opts: { limitStop?: string | null; cancelled?: boolean } = {}): RunOutcome {
  const all = messages as readonly Msg[];
  const last = all.at(-1);
  const output = textOf([...all].reverse().find((m) => m.role === "assistant")?.content);
  if (opts.limitStop) return { status: "failed", error: opts.limitStop, output };
  if (opts.cancelled || last?.stopReason === "aborted") return { status: "cancelled", error: null, output };
  if (last?.role === "assistant" && last.stopReason === "error") return { status: "failed", error: last.errorMessage ?? "error del proveedor", output };
  // The loop stopped after a tool and before an answer: Pi drops a context-overflow
  // reply to compact and retry, and when that fails nothing comes after the tool.
  if (last?.role === "toolResult") {
    const tool = (last as { toolName?: string }).toolName ?? "?";
    return { status: "failed", error: `terminó sin respuesta final (lo último fue la herramienta ${tool})`, output };
  }
  return { status: "done", error: null, output };
}

// Scripts a Spanish or English answer should not contain unless the user wrote in them.
const SCRIPTS: Array<[string, string]> = [
  ["chino o japonés", "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff"],
  ["coreano", "\\uac00-\\ud7af"],
  ["cirílico", "\\u0400-\\u04ff"],
  ["árabe", "\\u0600-\\u06ff"],
];
const FILE_EXT = /\.(md|mdx|txt|ts|tsx|js|jsx|mjs|cjs|json|jsonc|ya?ml|toml|py|sh|go|rs|java|kt|rb|php|c|h|cpp|hpp|cs|css|scss|html|sql|csv|tsv|pdf|docx?|xlsx?|pptx?|rpp|png|jpe?g|svg|log|env|lock|ini|cfg|conf|bib|tex)$/i;
const MAX_PATH_ISSUES = 5;

/**
 * Procedural check of a final answer (0 tokens): characters of a script the
 * conversation does not use (a model mixing languages), and cited files or
 * `path:line` citations that do not exist. Returns one line per problem.
 */
export function checkOutput(text: string, opts: { cwd: string; prompt?: string }): string[] {
  const issues: string[] = [];
  for (const [name, range] of SCRIPTS) {
    const char = new RegExp(`[${range}]`);
    if (!char.test(text) || (opts.prompt && char.test(opts.prompt))) continue;
    const words = [...new Set(text.match(new RegExp(`\\S*[${range}]+\\S*`, "g")) ?? [])];
    issues.push(`texto en ${name} mezclado en la respuesta: ${words.slice(0, 5).map((w) => `«${w}»`).join(", ")}`);
  }

  let pathIssues = 0;
  const seen = new Set<string>();
  for (const m of text.matchAll(/`([^`\n]+?)(?::(\d+)(?:-(\d+))?)?`/g)) {
    const [, raw, from, to] = m;
    const path = raw.trim();
    if (seen.has(m[0]) || pathIssues >= MAX_PATH_ISSUES) continue;
    seen.add(m[0]);
    if (!FILE_EXT.test(path) || /[*?<>|{}$]/.test(path) || /^[a-z]+:\/\//i.test(path) || path.startsWith("-")) continue;
    const abs = path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(opts.cwd, path);
    if (!existsSync(abs)) {
      // A bare name (`index.ts`) may live anywhere in the tree: not a problem by itself.
      if (!path.includes("/")) continue;
      pathIssues += 1;
      issues.push(`cita un archivo que no existe: ${path}`);
      continue;
    }
    if (from && statSync(abs).isFile()) {
      const lines = readFileSync(abs, "utf8").split("\n").length;
      const end = Number(to ?? from);
      if (end > lines) {
        pathIssues += 1;
        issues.push(`cita ${path}:${from}${to ? `-${to}` : ""} pero el archivo tiene ${lines} líneas`);
      }
    }
  }
  return issues;
}

type ToolMsg = Msg & { toolName?: string; isError?: boolean };
const MISSING_TOOL = /^Tool (\S+) not found$/;

/**
 * The last turn's tool calls, when every one failed: the answer was written on
 * errors only (a tool the agent does not have, a blocked or denied call), so a
 * `done` run may have done nothing. One line per problem, like checkOutput.
 */
export function checkToolErrors(messages: readonly unknown[]): string[] {
  const all = messages as readonly ToolMsg[];
  const turnStart = all.findLastIndex((m) => m.role === "user");
  const results = all.slice(turnStart + 1).filter((m) => m.role === "toolResult");
  if (!results.length || results.some((r) => !r.isError)) return [];
  const missing = [...new Set(results.map((r) => MISSING_TOOL.exec(textOf(r.content).trim())?.[1]).filter((t): t is string => Boolean(t)))];
  const others = results.filter((r) => !MISSING_TOOL.test(textOf(r.content).trim()));
  const issues: string[] = [];
  if (missing.length) issues.push(`pidió herramientas que este agente no tiene: ${missing.join(", ")} (añádelas en tools: o usa otro agente)`);
  if (others.length) {
    const first = textOf(others[0].content).trim().replace(/\s+/g, " ").slice(0, 120);
    issues.push(`fallaron todas sus herramientas (${others.length}): ${others[0].toolName ?? "?"}: ${first || "error"}`);
  }
  return issues;
}
