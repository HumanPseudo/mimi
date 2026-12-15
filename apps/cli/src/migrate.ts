import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createModelRuntime, hasIdentity, hasSecret, loadAccounts, mimiHome, saveAccounts, setSecret } from "@harness/core";
import type { Account, AccountsFile } from "@harness/shared";
import { confirm } from "./ask";

const PI_TOOLS = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
const slug = (s: string) => s.toLowerCase().replace(/\bagent\b/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// Scopes of the old lab chain become agents (plan: "Los scopes del lab se expresan como agentes").
const LAB = { nist_planning: "planner", nist_execution: "executor", nist_review: "reviewer" } as const;
// What each lab phase gets and hands on: the next phase (or the user) reads only the final answer.
const LAB_CONTRACT: Record<(typeof LAB)[keyof typeof LAB], { description: string; returns: string }> = {
  planner: { description: "Planifica las pruebas del laboratorio dentro del alcance", returns: "Pasos numerados con objetivo, host dentro del alcance, comando previsto y evidencia esperada." },
  executor: { description: "Ejecuta los pasos autorizados del laboratorio", returns: "Cada comando ejecutado con su resultado resumido y la ruta de su evidencia; lo que falló, dicho como fallo." },
  reviewer: { description: "Revisión adversaria de hallazgos y evidencias", returns: "Una lista de problemas (afirmación, evidencia, por qué no se sostiene), o exactamente OK." },
};

/**
 * One-off: the provider/account/model/agent tables of the old harness.db become
 * ~/.mimi/accounts.json and ~/.mimi/agents/*.md. Nothing that exists is overwritten.
 * Keys found in the environment or in the .env beside the database can move to secrets.
 */
export async function migrate(dbPath: string) {
  if (!existsSync(dbPath)) throw new Error(`no existe ${dbPath}`);
  const db = new Database(dbPath, { readonly: true });
  const q = <T>(sql: string) => db.query(sql).all() as T[];

  type Acc = { id: string; account: string; provider: string; kind: string; baseUrl: string | null; authRef: string | null; billing: string };
  const rows = q<Acc>(`select a.id, a.name account, p.name provider, p.kind, p.base_url baseUrl, a.auth_ref authRef, a.billing_type billing
    from provider_accounts a join providers p on p.id = a.provider_id where a.status = 'active'`);
  const models = q<{ providerId: string; accountId: string; key: string }>(
    `select m.provider_id providerId, a.id accountId, m.model_key key from ai_models m join provider_accounts a on a.provider_id = m.provider_id where m.is_active = 1`,
  );

  const existing = loadAccounts();
  const runtime = await createModelRuntime({});
  const accounts: AccountsFile = { ...existing };
  const nameOf = new Map<string, string>(); // old account id → new account name
  const perProvider = new Map<string, number>();
  for (const r of rows) perProvider.set(r.provider, (perProvider.get(r.provider) ?? 0) + 1);

  for (const r of rows) {
    const provider = slug(r.provider);
    const name = provider === "anthropic" ? "claude" : perProvider.get(r.provider)! > 1 ? slug(r.account) : provider;
    nameOf.set(r.id, name);
    const keys = models.filter((m) => m.accountId === r.id).map((m) => m.key);
    // Pi already knows this provider and model: use its catalog and endpoint.
    const builtin = keys.some((k) => runtime.getModel(provider, k));
    const account: Account = {
      provider,
      auth: r.authRef?.startsWith("env:") ? (r.authRef as Account["auth"]) : r.kind === "local" ? "none" : "pi-login",
      billing: r.kind === "local" ? "local" : r.billing === "free" ? "free" : "api",
      ...(builtin ? {} : { baseUrl: r.baseUrl ?? undefined, api: "openai-completions" }),
      models: keys,
    };
    if (accounts[name]) console.log(`= cuenta ${name}: ya existe, no se toca`);
    else {
      accounts[name] = account;
      console.log(`+ cuenta ${name} (${account.auth}${builtin ? ", catálogo de Pi" : `, ${account.baseUrl}`})`);
    }
  }
  saveAccounts(accounts);

  type Pol = { agent: string; scope: string; account: string; key: string };
  const policies = q<Pol>(`select g.name agent, p.task_scope scope, p.provider_account_id account, m.model_key key
    from agent_model_policies p join agents g on g.id = p.agent_id join ai_models m on m.id = p.model_id
    where p.enabled = 1 and m.is_active = 1 order by g.name, p.task_scope, p.priority`);
  const agents = q<{ id: string; name: string; prompt: string | null; tools: string | null }>(
    `select g.id, g.name, coalesce(g.system_prompt, r.system_prompt) prompt,
       (select group_concat(t.name) from role_tools rt join tools t on t.id = rt.tool_id where rt.role_id = r.id) tools
     from agents g join roles r on r.id = g.role_id where g.status = 'active'`,
  );

  const dir = join(mimiHome(), "agents");
  mkdirSync(dir, { recursive: true });
  const write = (name: string, chain: string[], tools: string[], prompt: string, extra = "") => {
    const file = join(dir, `${name}.md`);
    if (existsSync(file)) return console.log(`= agente ${name}: ya existe, no se toca`);
    if (chain.length === 0) return console.log(`- agente ${name}: sin modelos activos, omitido`);
    const [model, ...fallback] = chain;
    const fm = [`model: ${model}`, fallback.length ? `fallback: [${fallback.join(", ")}]` : "", tools.length ? `tools: [${tools.join(", ")}]` : "", extra]
      .filter(Boolean)
      .join("\n");
    writeFileSync(file, `---\n${fm}\n---\n${prompt.trim()}\n`);
    console.log(`+ agente ${name}: ${chain.join(" → ")}`);
  };
  const chainOf = (agent: string, scope: string) =>
    [...new Set(policies.filter((p) => p.agent === agent && p.scope === scope && nameOf.has(p.account)).map((p) => `${nameOf.get(p.account)}/${p.key}`))];

  for (const a of agents) {
    const tools = (a.tools ?? "").split(",").filter((t) => PI_TOOLS.has(t));
    write(slug(a.name), chainOf(a.name, "default"), tools, a.prompt ?? "");
    for (const [scope, lab] of Object.entries(LAB)) {
      if (policies.some((p) => p.agent === a.name && p.scope === scope)) {
        const c = LAB_CONTRACT[lab];
        write(lab, chainOf(a.name, scope), tools, `${a.prompt ?? ""}\n\nFase del laboratorio: ${scope.replace("nist_", "")}.`, `description: ${JSON.stringify(c.description)}\nreturns: ${JSON.stringify(c.returns)}`);
      }
    }
  }
  if (!existsSync(join(dir, "default.md")) && existsSync(join(dir, "dev.md"))) {
    writeFileSync(join(dir, "default.md"), readFileSync(join(dir, "dev.md")));
    console.log("+ agente default: copia de dev (el que abre `mimi` sin --agent)");
  }
  const scopes = [...new Set(policies.map((p) => p.scope))].filter((s) => s !== "default" && !(s in LAB));
  if (scopes.length) console.log(`! ámbitos sin migrar (crea un agente por cada uno si los usas): ${scopes.join(", ")}`);

  await offerSecrets(accounts, join(dirname(dbPath), ".env"));
}

/** `env:` accounts whose key is at hand can switch to an encrypted secret. */
async function offerSecrets(accounts: AccountsFile, envFile: string) {
  const fileEnv = existsSync(envFile)
    ? Object.fromEntries(
        readFileSync(envFile, "utf8")
          .split("\n")
          .map((l) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"?([^"\n]*)"?\s*$/.exec(l))
          .filter((m): m is RegExpExecArray => m !== null)
          .map((m) => [m[1], m[2]]),
      )
    : {};
  for (const [name, account] of Object.entries(accounts)) {
    if (!account.auth.startsWith("env:")) continue;
    const variable = account.auth.slice(4);
    const value = process.env[variable] ?? fileEnv[variable];
    if (!value) continue;
    if (!hasIdentity()) {
      console.log(`! ${name} usa ${variable}: crea la identidad (mimi secret init) y repite para cifrarla`);
      continue;
    }
    if (hasSecret(name) || !(await confirm(`¿Cifrar ${variable} como secreto ${name} y que la cuenta lo use?`))) continue;
    await setSecret(name, value);
    accounts[name] = { ...account, auth: `secret:${name}` };
    saveAccounts(accounts);
    console.log(`+ secreto ${name}; borra ${variable} de ${existsSync(envFile) ? envFile : "tu entorno"} cuando lo compruebes`);
  }
}
