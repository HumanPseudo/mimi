import type { Account, AccountsFile, WorkspaceConfig } from "@harness/shared";
import { isLocalAccount, piProviderOf } from "./accounts";
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./files";

export type Route = { ref: string; account: string; modelId: string; piProvider: string; local: boolean };
export type RouteResult =
  | { ok: true; route: Route; reason: string; skipped: Array<{ ref: string; why: string }> }
  | { ok: false; error: string; skipped: Array<{ ref: string; why: string }> };

/** Returns why an account (or its model) cannot be used now, or null when it can. */
export type CredentialCheck = (name: string, account: Account, modelId: string) => string | null;

/**
 * First usable model of the chain `model → fallback…`. A candidate is skipped
 * when its account is missing, paused, not local under localOnly, or has no credential.
 */
export function pickRoute(opts: {
  chain: string[];
  accounts: AccountsFile;
  workspace?: WorkspaceConfig;
  localOnly: boolean;
  credential: CredentialCheck;
}): RouteResult {
  const skipped: Array<{ ref: string; why: string }> = [];
  if (opts.chain.length === 0) return { ok: false, error: "agent_without_model", skipped };

  for (const ref of opts.chain) {
    const slash = ref.indexOf("/");
    let name = ref.slice(0, slash);
    const modelId = ref.slice(slash + 1);
    let account = opts.accounts[name];
    if (!account) {
      skipped.push({ ref, why: "cuenta inexistente" });
      continue;
    }
    // The workspace may move a provider to another account (D: thesis spends from the uni account).
    const remap = opts.workspace?.accounts?.[account.provider];
    if (remap && remap !== name) {
      const target = opts.accounts[remap];
      if (!target || target.provider !== account.provider) {
        skipped.push({ ref, why: `reasignación inválida a ${remap}` });
        continue;
      }
      name = remap;
      account = target;
    }
    const why = account.paused
      ? "cuenta en pausa"
      : opts.localOnly && !isLocalAccount(account)
        ? "localOnly: cuenta no local"
        : opts.credential(name, account, modelId);
    if (why) {
      skipped.push({ ref, why });
      continue;
    }
    const route = { ref, account: name, modelId, piProvider: piProviderOf(name, account), local: isLocalAccount(account) };
    const reason = skipped.length === 0 ? `${name}/${modelId}` : `${name}/${modelId} (antes: ${skipped.map((s) => `${s.ref}: ${s.why}`).join("; ")})`;
    return { ok: true, route, reason, skipped };
  }
  return { ok: false, error: opts.localOnly ? "no_local_model_available" : "no_model_available", skipped };
}

type Pauses = Record<string, { at: number; why: string }>;
/** Where pauses are kept: a file shared by every mimi process (CLI, API). */
export type CooldownStore = { read(): Pauses; write(pauses: Pauses): void };

/** ~/.mimi/cooldown.json: so another session, or the API, does not hit the same 429 again. */
export function fileCooldownStore(file: string): CooldownStore {
  return {
    read() {
      try {
        return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Pauses) : {};
      } catch {
        return {};
      }
    },
    write(pauses) {
      writeFileAtomic(file, JSON.stringify(pauses, null, 2) + "\n");
    },
  };
}

/**
 * Accounts that just failed (429, 5xx, network) step aside for a while, so
 * the next request goes down the chain. After `ms` they are tried again. With
 * a store, the pause holds for every session and process, not only this one.
 */
export class Cooldown {
  private until = new Map<string, { at: number; why: string }>();
  constructor(
    private ms = 5 * 60_000,
    private now = Date.now,
    private store?: CooldownStore,
  ) {}
  private load() {
    if (this.store) this.until = new Map(Object.entries(this.store.read()));
  }
  set(account: string, why: string) {
    this.load();
    this.until.set(account, { at: this.now() + this.ms, why });
    for (const [k, v] of this.until) if (v.at <= this.now()) this.until.delete(k);
    this.store?.write(Object.fromEntries(this.until));
  }
  /** Why the account is paused and until when, or null. */
  why(account: string): string | null {
    this.load();
    const d = this.until.get(account);
    if (!d || d.at <= this.now()) return null;
    return `${d.why}; en pausa hasta las ${new Date(d.at).toTimeString().slice(0, 5)}`;
  }
}

/** A provider's failure in a few words: what it means for the account, not the raw JSON. */
export function failureWhy(message: string | undefined): string {
  const m = message ?? "";
  if (/\b429\b|rate[_ ]limit|too many requests/i.test(m)) return "límite de peticiones de la cuenta (429)";
  if (/\b529\b|overloaded/i.test(m)) return "el proveedor está sobrecargado (529)";
  const status = /\b(5\d\d)\b/.exec(m)?.[1];
  if (status) return `el proveedor falló (${status})`;
  // The SDK's "Request timed out." after modelTimeoutSec: the model did not start answering.
  if (/request timed out/i.test(m)) return "no respondió a tiempo";
  if (/connection|network|ECONN|fetch failed|timed? ?out/i.test(m)) return "no se pudo conectar";
  return shortError(m);
}

/** Short, one-line form of a provider error for routingReason. */
export const shortError = (message: string | undefined) => (message ?? "error").replace(/\s+/g, " ").trim().slice(0, 120);
