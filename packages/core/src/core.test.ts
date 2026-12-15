import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountsFile } from "@harness/shared";
import { buildModelsJson, isLocalAccount, loadAccounts, takeEnvKeys } from "./accounts";
import { agentWithModel, listAgents, loadAgent } from "./agents";
import { Cooldown, failureWhy, fileCooldownStore, pickRoute } from "./routing";
import { initIdentity, listSecrets, setSecret, Vault } from "./secrets";

const home = mkdtempSync(join(tmpdir(), "mimi-home-"));
process.env.MIMI_HOME = home;

const accounts: AccountsFile = {
  "nvidia-personal": { provider: "nvidia", auth: "secret:nvidia-personal", baseUrl: "https://integrate.api.nvidia.com/v1", models: ["m/x"] },
  "nvidia-u": { provider: "nvidia", auth: "env:NV_U", baseUrl: "https://integrate.api.nvidia.com/v1", models: ["m/x"] },
  claude: { provider: "anthropic", auth: "pi-login" },
  ollama: { provider: "ollama", auth: "none", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3.1"] },
};
const ok = () => null;

describe("routing", () => {
  const chain = ["nvidia-personal/m/x", "ollama/llama3.1", "claude/claude-sonnet-5-5"];

  test("first usable model; model id keeps its slashes", () => {
    const r = pickRoute({ chain, accounts, localOnly: false, credential: ok });
    expect(r.ok && r.route).toEqual({ ref: chain[0], account: "nvidia-personal", modelId: "m/x", piProvider: "nvidia-personal", local: false });
  });

  test("paused account falls through and says why", () => {
    const r = pickRoute({ chain, accounts: { ...accounts, "nvidia-personal": { ...accounts["nvidia-personal"], paused: true } }, localOnly: false, credential: ok });
    expect(r.ok && r.route.account).toBe("ollama");
    expect(r.skipped).toEqual([{ ref: chain[0], why: "cuenta en pausa" }]);
  });

  test("missing credential falls through", () => {
    const r = pickRoute({ chain, accounts, localOnly: false, credential: (n) => (n === "ollama" || n === "nvidia-personal" ? "sin credencial" : null) });
    expect(r.ok && r.route.piProvider).toBe("anthropic");
  });

  test("localOnly keeps only local accounts and never reaches the cloud", () => {
    const r = pickRoute({ chain: ["nvidia-u/m/x", "claude/claude-sonnet-5-5"], accounts, localOnly: true, credential: ok });
    expect(r).toMatchObject({ ok: false, error: "no_local_model_available" });
  });

  test("workspace remaps a provider to another account", () => {
    const r = pickRoute({ chain, accounts, workspace: { accounts: { nvidia: "nvidia-u" } }, localOnly: false, credential: ok });
    expect(r.ok && r.route.account).toBe("nvidia-u");
  });

  test("an account that failed mid-run steps aside until its cooldown ends", () => {
    let t = 0;
    const cooldown = new Cooldown(1000, () => t);
    const pick = () => pickRoute({ chain, accounts, localOnly: false, credential: (n) => cooldown.why(n) });
    cooldown.set("nvidia-personal", "429 Too Many Requests");
    const r = pick();
    expect(r.ok && r.route.account).toBe("ollama");
    expect(r.skipped).toEqual([{ ref: chain[0], why: expect.stringMatching(/^429 Too Many Requests; en pausa hasta las \d\d:\d\d$/) }]);
    t = 1000;
    expect(pick().ok && (pick() as { route: { account: string } }).route.account).toBe("nvidia-personal");
  });

  test("a pause saved to the store holds for another session (another Cooldown, another process)", () => {
    let t = 0;
    const file = join(mkdtempSync(join(tmpdir(), "mimi-cool-")), "cooldown.json");
    new Cooldown(1000, () => t, fileCooldownStore(file)).set("claude", "límite de peticiones de la cuenta (429)");
    const other = new Cooldown(1000, () => t, fileCooldownStore(file));
    expect(other.why("claude")).toStartWith("límite de peticiones de la cuenta (429); en pausa hasta las ");
    expect(other.why("ollama")).toBeNull();
    t = 1000;
    expect(other.why("claude")).toBeNull();
    writeFileSync(file, "{roto");
    expect(new Cooldown(1000, () => t, fileCooldownStore(file)).why("claude")).toBeNull();
  });

  test("provider failures in a few words", () => {
    expect(failureWhy('429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}')).toBe("límite de peticiones de la cuenta (429)");
    expect(failureWhy("529 overloaded_error")).toBe("el proveedor está sobrecargado (529)");
    expect(failureWhy("503 Service Unavailable")).toBe("el proveedor falló (503)");
    expect(failureWhy("Connection error.: Unable to connect")).toBe("no se pudo conectar");
    expect(failureWhy("algo raro")).toBe("algo raro");
  });

  test("remap cannot jump to another provider", () => {
    const r = pickRoute({ chain: [chain[0]], accounts, workspace: { accounts: { nvidia: "claude" } }, localOnly: false, credential: ok });
    expect(r.ok).toBe(false);
  });
});

describe("accounts", () => {
  test("models.json carries endpoints and models, never auth", () => {
    const json = buildModelsJson(accounts);
    expect(Object.keys(json.providers)).toEqual(["nvidia-personal", "nvidia-u", "ollama"]);
    expect(JSON.stringify(json)).not.toContain("auth");
  });

  test("local means a loopback endpoint", () => {
    expect(isLocalAccount(accounts.ollama)).toBe(true);
    expect(isLocalAccount(accounts["nvidia-u"])).toBe(false);
    expect(isLocalAccount(accounts.claude)).toBe(false);
    expect(isLocalAccount({ provider: "x", auth: "none", baseUrl: "http://localhost.evil.com/v1", models: ["a"] })).toBe(false);
  });

  test("two accounts on one built-in provider are rejected", () => {
    const file = join(home, "dup.json");
    writeFileSync(file, JSON.stringify({ a: { provider: "openai", auth: "env:A" }, b: { provider: "openai", auth: "env:B" } }));
    expect(() => loadAccounts(file)).toThrow(/proveedor integrado openai/);
  });

  test("env keys move into memory and leave the environment", () => {
    const env: NodeJS.ProcessEnv = { NV_U: "k" };
    expect(takeEnvKeys(accounts, env).get("NV_U")).toBe("k");
    expect(env.NV_U).toBeUndefined();
  });
});

describe("agents", () => {
  test("a workspace agent replaces the global one; invalid frontmatter is refused", () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-ws-"));
    mkdirSync(join(home, "agents"), { recursive: true });
    mkdirSync(join(ws, ".mimi", "agents"), { recursive: true });
    writeFileSync(join(home, "agents", "dev.md"), "---\nmodel: claude/claude-sonnet-5-5\n---\nGlobal.");
    writeFileSync(join(home, "agents", "lab.md"), "---\nmodel: ollama/llama3.1\nlocalOnly: true\n---\nLab.");
    writeFileSync(join(ws, ".mimi", "agents", "dev.md"), "---\nmodel: ollama/llama3.1\nmcp: [reaper]\n---\nLocal.");
    expect(loadAgent("dev", ws)).toMatchObject({ scope: "workspace", model: "ollama/llama3.1", mcp: ["reaper"], prompt: "Local." });
    expect(listAgents(ws).map((a) => `${a.name}:${a.scope}`)).toEqual(["dev:workspace", "lab:global"]);
    writeFileSync(join(ws, ".mimi", "agents", "bad.md"), "---\nmodle: x/y\n---\n");
    expect(() => loadAgent("bad", ws)).toThrow(/bad\.md/);
  });
});

describe("secrets", () => {
  test("round trip; wrong passphrase fails; files are not plaintext", async () => {
    await initIdentity("frase de prueba");
    await setSecret("nvidia-u", "sk-123");
    expect(listSecrets()).toEqual(["nvidia-u"]);
    expect(readFileSync(join(home, "secrets", "nvidia-u.age")).includes("sk-123")).toBe(false);
    const seen: string[] = [];
    const vault = await Vault.unlock("frase de prueba", (n) => seen.push(n));
    expect(await vault.get("nvidia-u")).toBe("sk-123");
    expect(seen).toEqual(["nvidia-u"]);
    await expect(Vault.unlock("otra frase")).rejects.toThrow("passphrase_invalid");
    expect(readFileSync(join(home, "recipient.txt"), "utf8")).toStartWith("age1pq1");
  }, 30000);
});

describe("agentWithModel", () => {
  test("changes the chain and keeps the prompt and the other fields", () => {
    const text = "---\ndescription: Revisa\nmodel: a/x\nfallback:\n  - b/y\ntools: [read]\n---\nEres un revisor.\n";
    const out = agentWithModel(text, "nvidia/minimaxai/minimax-m3.1-flash", []);
    expect(out).toBe('---\ndescription: "Revisa"\nmodel: "nvidia/minimaxai/minimax-m3.1-flash"\ntools: ["read"]\n---\nEres un revisor.\n');
    expect(agentWithModel(out, "a/x", ["b/y"])).toContain('fallback: ["b/y"]');
  });

  test("creates an agent, and refuses an invalid model ref", () => {
    expect(agentWithModel(null, "a/x", [])).toBe('---\nmodel: "a/x"\n---\n');
    expect(() => agentWithModel(null, "sin-barra", [])).toThrow();
  });
});
