import type { Account, AccountsFile, WorkspaceConfig } from "@harness/shared";
import { isLocalAccount, piProviderOf } from "./accounts";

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

/**
 * Accounts that just failed mid-run (429, 5xx, network) step aside for a while,
 * so the next request goes down the chain. After `ms` they are tried again.
 */
export class Cooldown {
  private until = new Map<string, { at: number; why: string }>();
  constructor(
    private ms = 5 * 60_000,
    private now = Date.now,
  ) {}
  set(account: string, why: string) {
    this.until.set(account, { at: this.now() + this.ms, why });
  }
  /** Why the account is cooling down, or null. */
  why(account: string): string | null {
    const d = this.until.get(account);
    if (d && d.at <= this.now()) this.until.delete(account);
    return d && d.at > this.now() ? d.why : null;
  }
}

/** Short, one-line form of a provider error for routingReason. */
export const shortError = (message: string | undefined) => (message ?? "error").replace(/\s+/g, " ").trim().slice(0, 120);
