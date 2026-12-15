import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigConflictError,
  ConfigInvalidError,
  deleteConfigFile,
  listConfigVersions,
  readConfigFile,
  readConfigVersion,
  writeConfigFile,
  type ConfigFileRef,
} from "./config-files";

process.env.MIMI_HOME = mkdtempSync(join(tmpdir(), "mimi-cfg-home-"));
const ws = mkdtempSync(join(tmpdir(), "mimi-cfg-ws-"));

describe("config files", () => {
  test("hash locking: create, update, reject a stale hash", async () => {
    const ref: ConfigFileRef = { kind: "workspace-config", workspace: ws };
    expect(readConfigFile(ref)).toEqual({ exists: false, content: "", hash: null });
    const { hash } = await writeConfigFile(ref, '{ "agent": "dev" }\n', null);
    expect(readFileSync(join(ws, ".mimi", "config.json"), "utf8")).toContain("dev");
    await expect(writeConfigFile(ref, '{ "agent": "x" }\n', null)).rejects.toBeInstanceOf(ConfigConflictError);
    const second = await writeConfigFile(ref, '{ "agent": "ops" }\n', hash);
    expect(second.hash).not.toBe(hash);
    // The previous content is a version.
    const versions = listConfigVersions(ref);
    expect(versions).toHaveLength(1);
    expect(readConfigVersion(ref, versions[0].id)).toContain('"dev"');
  });

  test("schemas reject before writing", async () => {
    const cfg: ConfigFileRef = { kind: "workspace-config", workspace: ws };
    const { hash } = readConfigFile(cfg);
    await expect(writeConfigFile(cfg, '{ "agnt": "dev" }', hash)).rejects.toBeInstanceOf(ConfigInvalidError);
    await expect(writeConfigFile(cfg, '{ "middlewares": ["nope"] }', hash)).rejects.toThrow(/config_invalid/);
    await expect(writeConfigFile({ kind: "accounts" }, '{ "a": { "provider": "openai", "auth": "env:K" }, "b": { "provider": "openai", "auth": "env:J" } }', null)).rejects.toBeInstanceOf(ConfigInvalidError);
    await expect(writeConfigFile({ kind: "agent", scope: "global", name: "dev" }, "---\nmodel: sin-barra\n---\nhola", null)).rejects.toBeInstanceOf(ConfigInvalidError);
    await expect(writeConfigFile({ kind: "mcp", workspace: ws }, '{ "mcpServers": { "x": { "foo": 1 } } }', null)).rejects.toBeInstanceOf(ConfigInvalidError);
    await writeConfigFile({ kind: "mcp", workspace: ws }, '{ "mcpServers": { "x": { "command": "true" } } }', null);
    await expect(writeConfigFile({ kind: "agent", name: "../etc" , workspace: ws}, "x", null)).rejects.toThrow();
  });

  test("the global mcp.json is Pi's, validated as Pi's agent dir", async () => {
    const before = process.env.PI_CODING_AGENT_DIR;
    const agentDir = mkdtempSync(join(tmpdir(), "mimi-cfg-pi-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
    try {
      const ref: ConfigFileRef = { kind: "mcp", scope: "global" };
      await expect(writeConfigFile(ref, '{ "mcpServers": { "x": { "enabled": false } } }', null)).rejects.toBeInstanceOf(ConfigInvalidError);
      const { hash } = await writeConfigFile(ref, '{ "mcpServers": { "reaper": { "command": "true" } } }', null);
      expect(readFileSync(join(agentDir, "mcp.json"), "utf8")).toContain("reaper");
      await writeConfigFile(ref, '{ "mcpServers": {} }', hash);
      expect(listConfigVersions(ref)).toHaveLength(1);
    } finally {
      if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = before;
    }
  });

  test("deleting an agent keeps it as a version", async () => {
    const ref: ConfigFileRef = { kind: "agent", scope: "workspace", workspace: ws, name: "rev" };
    const { hash } = await writeConfigFile(ref, "---\ndescription: revisor\n---\nRevisa.\n", null);
    deleteConfigFile(ref, hash);
    expect(readConfigFile(ref).exists).toBe(false);
    expect(readConfigVersion(ref, listConfigVersions(ref)[0].id)).toContain("Revisa.");
  });
});
