import { Database } from "bun:sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { resolve } from "node:path";

const databaseUrl = process.env.DATABASE_URL ?? "./harness.db";
const apiRoot = resolve(import.meta.dir, "../..");
const dbPath =
  databaseUrl === ":memory:"
    ? databaseUrl
    : databaseUrl.startsWith("file:")
      ? databaseUrl.slice("file:".length)
      : databaseUrl.startsWith("/")
        ? databaseUrl
        : resolve(apiRoot, databaseUrl);

const sqlite = new Database(dbPath, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");

const db = drizzle(sqlite);
migrate(db, { migrationsFolder: resolve(apiRoot, "drizzle") });
sqlite.close();

console.log(`migrations applied: ${dbPath}`);
