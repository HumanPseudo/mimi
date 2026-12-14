import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyTemplate, type PlannedFile } from "./templates";
import type { CheckResult } from "./check";

/**
 * A pending context proposal: the text for the folder's context file and the
 * template files. Nothing reaches AGENTS.md / CLAUDE.md until it is approved.
 */
export type ContextProposal = {
  /** The file Pi loads here (it reads only one per folder), or AGENTS.md when there is none. */
  target: string;
  /** create: a new file. append: new sections at the end of the file in place; it is never rewritten. */
  mode: "create" | "append";
  text: string | null;
  template: PlannedFile[];
  check: CheckResult | null;
  review: string | null;
  createdAt: string;
};

const dir = (ws: string) => join(ws, ".mimi", "context-proposal");
const file = (ws: string) => join(dir(ws), "proposal.json");

export function readContextProposal(ws: string): ContextProposal | null {
  return existsSync(file(ws)) ? (JSON.parse(readFileSync(file(ws), "utf8")) as ContextProposal) : null;
}

/** Saves (or updates) the proposal; the text also goes to a .md beside it, to read or edit by hand. */
export function saveContextProposal(ws: string, patch: Partial<ContextProposal> & Pick<ContextProposal, "target" | "mode">): ContextProposal {
  const current = readContextProposal(ws);
  const next: ContextProposal = { text: null, template: [], check: null, review: null, ...current, ...patch, createdAt: new Date().toISOString() };
  mkdirSync(dir(ws), { recursive: true });
  writeFileSync(file(ws), JSON.stringify(next, null, 2) + "\n");
  if (next.text !== null) writeFileSync(join(dir(ws), "context.md"), next.text);
  return next;
}

/** Writes what was approved: missing template files, then the context text (created, or appended). */
export function approveContextProposal(ws: string): string[] {
  const p = readContextProposal(ws);
  if (!p) throw new Error("context_proposal_not_found");
  // The .md beside the proposal may have been edited by hand: it wins.
  const md = join(dir(ws), "context.md");
  const text = existsSync(md) ? readFileSync(md, "utf8") : p.text;
  const written = applyTemplate(ws, p.template);
  if (text?.trim()) {
    const target = join(ws, p.target);
    if (p.mode === "append" && existsSync(target)) {
      appendFileSync(target, `\n\n<!-- Añadido con mimi /init el ${new Date().toISOString().slice(0, 10)} -->\n\n${text.trim()}\n`);
    } else if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${text.trim()}\n`);
    } else throw new Error(`${p.target} ya existe: la propuesta no lo sobrescribe`);
    written.push(p.target);
  }
  rmSync(dir(ws), { recursive: true, force: true });
  return written;
}

export function rejectContextProposal(ws: string) {
  if (!existsSync(dir(ws))) throw new Error("context_proposal_not_found");
  rmSync(dir(ws), { recursive: true, force: true });
}
