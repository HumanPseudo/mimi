import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { resolve } from "node:path";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL ?? "./harness.db";

const dbPath =
  databaseUrl === ":memory:"
    ? databaseUrl
    : databaseUrl.startsWith("file:")
      ? databaseUrl.slice("file:".length)
      : databaseUrl.startsWith("/")
        ? databaseUrl
        : resolve(import.meta.dir, "../..", databaseUrl);

const sqlite = new Database(dbPath, { create: true });

sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");

export const db = drizzle(sqlite, { schema });

