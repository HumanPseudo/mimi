import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { z } from "zod";

/** ~/.mimi, or MIMI_HOME (tests, several installs). */
export const mimiHome = () => process.env.MIMI_HOME ?? join(homedir(), ".mimi");

export class ConfigError extends Error {
  constructor(readonly file: string, readonly detail: string) {
    super(`${file}: ${detail}`);
  }
}

/** Reads and validates a JSON config file. Missing file → `fallback`. */
export function readJsonFile<S extends z.ZodTypeAny>(file: string, schema: S, fallback: z.input<S>): z.output<S> {
  if (!existsSync(file)) return schema.parse(fallback);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new ConfigError(file, "JSON inválido");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(file, parsed.error.issues.map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`).join("; "));
  }
  return parsed.data;
}

/** Write to a temp file and rename, so readers never see half a file. */
export function writeFileAtomic(file: string, content: string | Uint8Array, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode });
  renameSync(tmp, file);
}
