import { Database } from "bun:sqlite";
import { readFileSync, rmSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { drizzle } from "drizzle-orm/bun-sqlite";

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

if (process.env.CONFIRM_RESET !== "1") {
  console.error("refusing to reset: set CONFIRM_RESET=1 to proceed");
  process.exit(1);
}

if (dbPath === ":memory:") {
  console.error("refusing to reset :memory: database; use a file DATABASE_URL");
  process.exit(1);
}

const rel = relative(apiRoot, dbPath);
if (rel.startsWith("..") || isAbsolute(rel)) {
  console.error(`refusing to reset database outside apps/api: ${dbPath}`);
  process.exit(1);
}

for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(dbPath + suffix, { force: true });
}

const sqlite = new Database(dbPath, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");
const db = drizzle(sqlite);
migrate(db, { migrationsFolder: resolve(apiRoot, "drizzle") });
const seedSql = readFileSync(resolve(apiRoot, "seed.sql"), "utf8");
sqlite.exec(seedSql);
const counts = sqlite
  .query(
    `SELECT
      (SELECT COUNT(*) FROM roles) AS roles,
      (SELECT COUNT(*) FROM agents) AS agents,
      (SELECT COUNT(*) FROM tools) AS tools,
      (SELECT COUNT(*) FROM agent_model_policies) AS policies,
      (SELECT COUNT(*) FROM budgets) AS budgets`,
  )
  .get() as Record<string, number>;
sqlite.close();

console.log(`reset complete: ${dbPath}`);
console.log(`seed: roles=${counts.roles} agents=${counts.agents} tools=${counts.tools} policies=${counts.policies} budgets=${counts.budgets}`);
