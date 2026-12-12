import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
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
sqlite.exec("PRAGMA foreign_keys = ON;");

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
console.log(`seed applied: roles=${counts.roles} agents=${counts.agents} tools=${counts.tools} policies=${counts.policies} budgets=${counts.budgets}`);
