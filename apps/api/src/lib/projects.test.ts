import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveProject } from "./projects";

const root = mkdtempSync(join(tmpdir(), "mimi-projects-"));
const outside = mkdtempSync(join(tmpdir(), "mimi-outside-"));
mkdirSync(join(root, "tesis", ".mimi"), { recursive: true });
writeFileSync(join(root, "tesis", ".mimi", "config.json"), JSON.stringify({ localOnly: true, defaultTaskScope: "research" }));
mkdirSync(join(root, "plain"));
mkdirSync(join(root, "broken", ".mimi"), { recursive: true });
writeFileSync(join(root, "broken", ".mimi", "config.json"), JSON.stringify({ localOnly: "yes" }));
writeFileSync(join(root, "a-file"), "x");
symlinkSync(outside, join(root, "linked"));

const code = (name: string, r: string | undefined = root) => {
  try {
    resolveProject(name, r);
    return "ok";
  } catch (e) {
    return (e as Error).message;
  }
};

test("names cannot leave the root", () => {
  for (const name of ["..", "../etc", "a/b", "/etc", ".mimi", "", "x".repeat(101)]) {
    expect(code(name)).toBe("project_invalid");
  }
});

test("resolves folders and their config", () => {
  expect(resolveProject("tesis", root).config).toEqual({ localOnly: true, defaultTaskScope: "research", agentId: undefined });
  expect(resolveProject("plain", root).config).toEqual({});
  expect(resolveProject("linked", root).path).toBe(outside); // owner-placed symlink is followed
});

test("errors", () => {
  expect(code("missing")).toBe("project_not_found");
  expect(code("a-file")).toBe("project_not_found");
  expect(code("broken")).toBe("project_config_invalid");
  expect(code("tesis", "")).toBe("projects_root_not_configured");
});
