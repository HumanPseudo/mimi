import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { Account } from "@harness/shared";
import { tables, type History } from "./history";

/**
 * Spend comes from Pi's usage on each model response (usage_events): tokens,
 * and cost from the catalog or the account's own model `cost`. A month is the
 * calendar month in local time.
 */

export type Spend = { costUsd: number; tokens: number; requests: number; errors: number };
export type Month = { from: Date; to: Date };

/** `2026-12`, or the current month. */
export function monthOf(ym?: string, now = new Date()): Month {
  const m = ym?.match(/^(\d{4})-(\d{2})$/);
  const year = m ? Number(m[1]) : now.getFullYear();
  const month = m ? Number(m[2]) - 1 : now.getMonth();
  return { from: new Date(year, month, 1), to: new Date(year, month + 1, 1) };
}

const spendColumns = {
  costUsd: sql<number>`coalesce(sum(${tables.usageEvents.costUsd}), 0)`,
  tokens: sql<number>`coalesce(sum(${tables.usageEvents.inputTokens} + ${tables.usageEvents.outputTokens}), 0)`,
  requests: sql<number>`count(*)`,
  errors: sql<number>`coalesce(sum(case when ${tables.usageEvents.status} = 'error' then 1 else 0 end), 0)`,
};

const inMonth = (m: Month) => and(gte(tables.usageEvents.measuredAt, m.from), lt(tables.usageEvents.measuredAt, m.to));
const zero = (): Spend => ({ costUsd: 0, tokens: 0, requests: 0, errors: 0 });

export function spendByAccount(db: History, month = monthOf()): Record<string, Spend> {
  const rows = db.select({ account: tables.usageEvents.account, ...spendColumns }).from(tables.usageEvents).where(inMonth(month)).groupBy(tables.usageEvents.account).all();
  return Object.fromEntries(rows.map(({ account, ...s }) => [account, s]));
}

export function spendByWorkspace(db: History, month = monthOf()): Record<string, Spend> {
  const rows = db
    .select({ workspaceId: tables.runs.workspaceId, ...spendColumns })
    .from(tables.usageEvents)
    .innerJoin(tables.runs, eq(tables.usageEvents.runId, tables.runs.id))
    .where(inMonth(month))
    .groupBy(tables.runs.workspaceId)
    .all();
  return Object.fromEntries(rows.map(({ workspaceId, ...s }) => [workspaceId, s]));
}

const accountSpend = (db: History, name: string, month: Month): Spend =>
  db.select(spendColumns).from(tables.usageEvents).where(and(eq(tables.usageEvents.account, name), inMonth(month))).get() ?? zero();

const workspaceSpend = (db: History, workspaceId: string, month: Month): Spend =>
  db
    .select(spendColumns)
    .from(tables.usageEvents)
    .innerJoin(tables.runs, eq(tables.usageEvents.runId, tables.runs.id))
    .where(and(eq(tables.runs.workspaceId, workspaceId), inMonth(month)))
    .get() ?? zero();

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Why the account is over its monthly limit, or null. */
export function accountOverLimit(db: History, name: string, account: Account, month = monthOf()): string | null {
  const limits = account.limits;
  if (limits?.monthlyUsd === undefined && limits?.monthlyTokens === undefined) return null;
  const s = accountSpend(db, name, month);
  if (limits.monthlyUsd !== undefined && s.costUsd >= limits.monthlyUsd) return `límite mensual superado (${usd(s.costUsd)} de ${usd(limits.monthlyUsd)})`;
  if (limits.monthlyTokens !== undefined && s.tokens >= limits.monthlyTokens) return `límite mensual superado (${s.tokens} de ${limits.monthlyTokens} tokens)`;
  return null;
}

export type Budget = { monthlyUsd: number | null; monthlyTokens: number | null };

export function getBudget(db: History, workspaceId: string): Budget | null {
  const row = db.select().from(tables.budgets).where(eq(tables.budgets.workspaceId, workspaceId)).get();
  return row ? { monthlyUsd: row.monthlyUsd, monthlyTokens: row.monthlyTokens } : null;
}

/** null, or both limits null, removes the budget. */
export function setBudget(db: History, workspaceId: string, budget: Budget | null) {
  if (!budget || (budget.monthlyUsd === null && budget.monthlyTokens === null)) {
    db.delete(tables.budgets).where(eq(tables.budgets.workspaceId, workspaceId)).run();
    return;
  }
  for (const v of [budget.monthlyUsd, budget.monthlyTokens]) if (v !== null && !(Number.isFinite(v) && v >= 0)) throw new Error("budget_invalid");
  const values = { workspaceId, ...budget, updatedAt: new Date() };
  db.insert(tables.budgets).values(values).onConflictDoUpdate({ target: tables.budgets.workspaceId, set: values }).run();
}

/** Why the workspace is over its monthly budget, or null. */
export function workspaceOverBudget(db: History, workspaceId: string, month = monthOf()): string | null {
  const b = getBudget(db, workspaceId);
  if (!b) return null;
  const s = workspaceSpend(db, workspaceId, month);
  if (b.monthlyUsd !== null && s.costUsd >= b.monthlyUsd) return `presupuesto mensual del workspace agotado (${usd(s.costUsd)} de ${usd(b.monthlyUsd)})`;
  if (b.monthlyTokens !== null && s.tokens >= b.monthlyTokens) return `presupuesto mensual del workspace agotado (${s.tokens} de ${b.monthlyTokens} tokens)`;
  return null;
}
