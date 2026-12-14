import { join } from "node:path";
import { AccountsFileSchema, type Account, type AccountsFile } from "@harness/shared";
import { ConfigError, mimiHome, readJsonFile, writeFileAtomic } from "./files";

export const accountsPath = () => join(mimiHome(), "accounts.json");
export const modelsPath = () => join(mimiHome(), "models.json");

export function loadAccounts(file = accountsPath()): AccountsFile {
  return checkAccounts(readJsonFile(file, AccountsFileSchema, {}), file);
}

/** Rules across accounts that the schema cannot express. */
export function checkAccounts(accounts: AccountsFile, file = accountsPath()): AccountsFile {
  // Without baseUrl an account is Pi's built-in provider itself, and Pi keys
  // credentials by provider ID: two such accounts would share one key.
  const builtin = new Map<string, string>();
  for (const [name, account] of Object.entries(accounts)) {
    if (account.baseUrl) continue;
    const other = builtin.get(account.provider);
    if (other) throw new ConfigError(file, `${other} y ${name} usan el proveedor integrado ${account.provider}; da baseUrl a una de ellas`);
    builtin.set(account.provider, name);
  }
  return accounts;
}

export function saveAccounts(accounts: AccountsFile, file = accountsPath()) {
  AccountsFileSchema.parse(accounts);
  writeFileAtomic(file, JSON.stringify(accounts, null, 2) + "\n");
}

/** The Pi provider ID that serves an account's models. */
export const piProviderOf = (name: string, account: Account) => (account.baseUrl ? name : account.provider);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Local = the account's endpoint is this machine. Built-in providers never are. */
export function isLocalAccount(account: Account): boolean {
  if (!account.baseUrl) return false;
  try {
    return LOCAL_HOSTS.has(new URL(account.baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Pi's models.json for the accounts with their own endpoint. Endpoints only: never keys. */
export function buildModelsJson(accounts: AccountsFile) {
  const providers: Record<string, unknown> = {};
  for (const [name, account] of Object.entries(accounts)) {
    if (!account.baseUrl) continue;
    providers[name] = {
      baseUrl: account.baseUrl,
      api: account.api ?? "openai-completions",
      models: (account.models ?? []).map((m) => (typeof m === "string" ? { id: m } : m)),
    };
  }
  return { providers };
}

export function writeModelsJson(accounts: AccountsFile, file = modelsPath()) {
  writeFileAtomic(file, JSON.stringify(buildModelsJson(accounts), null, 2) + "\n");
}

/**
 * Reads the `env:` keys of every account into memory and removes them from the
 * process environment, so no child process (bash, MCP servers, `!` commands)
 * inherits them. Call once, before anything is spawned.
 */
export function takeEnvKeys(accounts: AccountsFile, env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  const keys = new Map<string, string>();
  for (const account of Object.values(accounts)) {
    if (!account.auth.startsWith("env:")) continue;
    const name = account.auth.slice(4);
    const value = env[name];
    if (value) keys.set(name, value);
    delete env[name];
  }
  return keys;
}
