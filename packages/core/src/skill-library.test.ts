import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "mimi-home-"));
process.env.MIMI_HOME = home;
const { disableSkills, enabledLibrarySkills, enableSkills, importSkills, libraryDir, listLibrary } = await import("./skill-library");
const { listSkills } = await import("./skills");

const skill = (dir: string, name: string, description = `does ${name}`) => {
  mkdirSync(join(dir, name, "refs"), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nBody of ${name}.\n`);
  writeFileSync(join(dir, name, "refs", "a.md"), "ref");
};

describe("skill library", () => {
  const claude = mkdtempSync(join(tmpdir(), "claude-skills-"));
  const opencode = mkdtempSync(join(tmpdir(), "opencode-skills-"));
  const agents = mkdtempSync(join(tmpdir(), "agents-skills-"));
  skill(claude, "wrangler");
  skill(opencode, "wrangler", "other copy");
  skill(agents, "ponytail");
  symlinkSync(join(agents, "ponytail"), join(claude, "ponytail"));
  mkdirSync(join(claude, "learned")); // not a skill
  skill(claude, "Bad_Name");

  test("import: symlinks resolved, first source wins, re-import keeps edits", () => {
    const r = importSkills([claude, opencode, agents]);
    expect(r.added.sort()).toEqual(["ponytail", "wrangler"]);
    expect(r.skipped).toEqual(["Bad_Name"]);
    expect(readFileSync(join(libraryDir(), "wrangler", "refs", "a.md"), "utf8")).toBe("ref");
    expect(listLibrary().map((s) => s.description)).toEqual(["does ponytail", "does wrangler"]);
    writeFileSync(join(libraryDir(), "wrangler", "SKILL.md"), "---\nname: wrangler\ndescription: edited\n---\n");
    expect(importSkills([claude]).kept).toContain("wrangler");
    expect(listLibrary().find((s) => s.name === "wrangler")?.description).toBe("edited");
  });

  test("a folder uses only the skills it enables", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-ws-"));
    mkdirSync(join(ws, ".mimi"));
    writeFileSync(join(ws, ".mimi", "config.json"), JSON.stringify({ agent: "dev" }));
    expect(listSkills(ws)).toEqual([]);
    await expect(enableSkills(ws, ["nope"])).rejects.toThrow("skill_not_in_library:nope");
    expect(await enableSkills(ws, ["wrangler"])).toEqual(["wrangler"]);
    const config = JSON.parse(readFileSync(join(ws, ".mimi", "config.json"), "utf8"));
    expect(config).toEqual({ agent: "dev", skills: ["wrangler"] });
    expect(listSkills(ws).map((s) => [s.name, s.scope])).toEqual([["wrangler", "library"]]);
    expect(enabledLibrarySkills(config.skills).skills.map((s) => s.name)).toEqual(["wrangler"]);
    expect(await disableSkills(ws, ["wrangler"])).toEqual([]);
    expect(JSON.parse(readFileSync(join(ws, ".mimi", "config.json"), "utf8"))).toEqual({ agent: "dev" });
    // Each write went through writeConfigFile: the previous content is a version.
    expect(readdirSync(join(ws, ".mimi", ".history", ".mimi%config.json")).length).toBe(2);
  });

  test("a hand-made skill whose folder is not its name is found by name", async () => {
    const ws = mkdtempSync(join(tmpdir(), "mimi-ws-"));
    mkdirSync(join(libraryDir(), "folder-x"));
    writeFileSync(join(libraryDir(), "folder-x", "SKILL.md"), "---\nname: real-name\ndescription: d\n---\n");
    await enableSkills(ws, ["real-name"]);
    expect(listSkills(ws).map((s) => [s.name, s.scope])).toEqual([["real-name", "library"]]);
    expect(enabledLibrarySkills(["real-name"]).skills.map((s) => s.name)).toEqual(["real-name"]);
  });
});
