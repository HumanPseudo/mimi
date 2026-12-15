import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { loadAgent } from "../agents";
import { applyTemplate, approveContextProposal, buildInventory, checkContext, citedExcerpts, draftPrompt, isExcluded, nameMeta, planTemplate, readContextProposal, saveContextProposal, summarizeRpp } from "./index";

process.env.MIMI_HOME = mkdtempSync(join(tmpdir(), "mimi-ctx-home-"));

function folder(files: Record<string, string>) {
  const ws = mkdtempSync(join(tmpdir(), "mimi-ctx-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(ws, rel, ".."), { recursive: true });
    writeFileSync(join(ws, rel), body);
  }
  return ws;
}

const RPP = `<REAPER_PROJECT 0.1 "7.0/linux-x86_64" 1700000000
  TEMPO 94 4 4
  SAMPLERATE 48000 0 0
  <TRACK {A}
    NAME "Bajo"
    <FXCHAIN
      <VST "VST3: ReaEQ (Cockos)" reaeq.vst3 0
      >
      <JS utility/volume ""
      >
    >
    <ITEM
      POSITION 0
      LENGTH 12.5
    >
    <ITEM
      POSITION 12.5
      LENGTH 4
    >
  >
  <TRACK {B}
    NAME "Voz"
  >
>
`;

describe("inventory", () => {
  test("empty folder", () => {
    const inv = buildInventory(folder({}));
    expect(inv.state).toBe("empty");
    expect(inv.files.total).toBe(0);
  });

  test("code without context: manifest, scripts, sensitive files, dev template", () => {
    const ws = folder({
      "package.json": JSON.stringify({ name: "x", scripts: { test: "bun test", build: "tsc" } }),
      "src/index.ts": "export const a = 1;\n",
      ".env": "TOKEN=abc",
      "README.md": "# X\n",
    });
    const inv = buildInventory(ws);
    expect(inv.state).toBe("code");
    expect(inv.kind.template).toBe("dev");
    expect(inv.manifests.find((m) => m.type === "node")?.commands).toMatchObject({ test: expect.any(String), build: expect.any(String) });
    expect(inv.sensitive).toContain(".env");
    expect(inv.loaded).toBeNull();
  });

  test("context file: the one Pi loads, in Pi's order", () => {
    const inv = buildInventory(folder({ "CLAUDE.md": "# c\n", "AGENTS.md": "# a\n", "x.py": "" }));
    expect(inv.state).toBe("context");
    expect(inv.loaded).toBe("AGENTS.md");
  });

  test("git repo: ignored files stay out, the user's commits make it their own", () => {
    const ws = folder({ ".gitignore": "dist/\n", "dist/out.js": "", "main.go": "package main\n", "go.mod": "module x\n" });
    const g = (...a: string[]) => spawnSync("git", ["-c", "user.email=yo@example.test", "-c", "user.name=Yo", "-c", "commit.gpgsign=false", ...a], { cwd: ws });
    g("init", "-q");
    g("config", "user.email", "yo@example.test");
    g("add", ".");
    g("commit", "-qm", "init");
    const inv = buildInventory(ws);
    expect(inv.git.repo).toBe(true);
    expect(inv.origin).toBe("own");
    expect(inv.files.total).toBe(3);
  });

  test("audio: Reaper project summarized, never the audio", () => {
    const inv = buildInventory(folder({ "Afro 94bpm A minor.RPP": RPP, "Audio/take.wav": "RIFF" }));
    expect(inv.kind.template).toBe("audio");
    expect(inv.audio[0]).toMatchObject({ tempo: 94, sampleRate: 48000, items: 2 });
  });

  test("exclude in .mimi/config.json keeps paths out of the inventory", () => {
    const ws = folder({ ".mimi/config.json": JSON.stringify({ exclude: ["privado/"] }), "privado/cv.pdf": "x", "notas/a.md": "# a\n" });
    const inv = buildInventory(ws);
    expect(inv.excluded).toContain("privado/cv.pdf");
    expect(inv.docs).not.toContain("privado/cv.pdf");
    expect(inv.ragSources).toContain("!privado/**");
  });
});

test("summarizeRpp: tempo, tracks, FX, length", () => {
  const s = summarizeRpp(RPP, "a.RPP");
  expect(s.tracks.map((t) => t.name)).toEqual(["Bajo", "Voz"]);
  expect(s.tracks[0].fx).toEqual(["ReaEQ (Cockos)", "utility/volume"]);
  expect(s.tracks[0].items).toBe(2);
});

test("nameMeta reads key, bpm and tuning from a name", () => {
  expect(nameMeta("Afro 94bpm A minor 432hz")).toEqual({ key: "A minor", bpm: 94, tuningHz: 432 });
  expect(nameMeta("proyecto")).toBeNull();
});

test("isExcluded: folders, globs, exact paths", () => {
  expect(isExcluded("privado/a.pdf", ["privado/"])).toBe(true);
  expect(isExcluded("privado/a.pdf", ["privado"])).toBe(true);
  expect(isExcluded("x/notas.docx", ["**/*.docx"])).toBe(true);
  expect(isExcluded("privadox/a", ["privado"])).toBe(false);
});

describe("checkContext", () => {
  const ws = folder({
    "package.json": JSON.stringify({ scripts: { test: "bun test" } }),
    "src/a.ts": "uno\ndos\ntres\n",
    ".env": "K=1",
  });
  const inv = buildInventory(ws);

  test("accepts cited lines and declared commands", () => {
    const r = checkContext(ws, "## Propósito\nHace algo (`src/a.ts:1-2`).\n## Comandos\n`npm run test`\n", inv);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.citations).toBe(1);
  });

  test("rejects invented paths, lines past the end, unknown scripts, keys and sensitive files", () => {
    const r = checkContext(
      ws,
      "## A\n`src/nope.ts` y `src/a.ts:40`\n## B\n`npm run deploy` y `.env:1`\nnvapi-abcdefghijklmnopqrstuvwxyz\n",
      inv,
    );
    expect(r.ok).toBe(false);
    const all = r.problems.join("\n");
    for (const s of ["src/nope.ts", "src/a.ts:40", "deploy", ".env", "clave"]) expect(all).toContain(s);
  });

  test("needs sections", () => {
    expect(checkContext(ws, "texto sin secciones", inv).ok).toBe(false);
  });
});

describe("templates and proposal", () => {
  test("lab: excludes personal files, local-only agents; applies only what is missing", () => {
    const ws = folder({ "evidencias/nmap.txt": "x", "notas.md": "# n\n" });
    const inv = buildInventory(ws);
    expect(inv.kind.template).toBe("lab");
    const files = planTemplate(ws, inv, "lab");
    expect(files.map((f) => f.path)).toEqual(expect.arrayContaining([".mimi/config.json", ".mimi/agents/executor.md", ".mimi/agents/reviewer.md", ".mimi/agents/writer.md"]));
    applyTemplate(ws, files);
    const executor = loadAgent("executor", ws)!;
    expect(executor.localOnly).toBe(true);
    expect(executor.middlewares).toEqual([{ name: "approvals", tools: ["bash"] }, "trim-results"]);
    expect(loadAgent("reviewer", ws)!.tools).toEqual(["read", "grep", "find", "ls"]);
    // Contracts: the executor hands its steps to the local reviewer; the reviewer says what it returns.
    expect(executor.delegates).toEqual(["reviewer"]);
    expect(loadAgent("reviewer", ws)!.returns).toContain("OK");
    expect(loadAgent("writer", ws)!.delegates).toBeUndefined();
  });

  test("audio: backup skill with an executable script", () => {
    const ws = folder({ "song.RPP": RPP });
    const inv = buildInventory(ws);
    saveContextProposal(ws, { target: "AGENTS.md", mode: "create", template: planTemplate(ws, inv, "audio"), text: "## Propósito\nx\n## Qué no tocar\ny\n" });
    const written = approveContextProposal(ws);
    expect(written).toEqual(expect.arrayContaining(["AGENTS.md", ".mimi/agents/audio.md", ".pi/skills/backup-rpp/SKILL.md"]));
    const script = join(ws, ".pi/skills/backup-rpp/scripts/backup.sh");
    expect(statSync(script).mode & 0o111).not.toBe(0);
    expect(readContextProposal(ws)).toBeNull();
  });

  test("append adds a dated block to the existing file; create never overwrites", () => {
    const ws = folder({ "CLAUDE.md": "# Original\n" });
    saveContextProposal(ws, { target: "CLAUDE.md", mode: "append", text: "## Nuevo\nalgo\n" });
    approveContextProposal(ws);
    const after = readFileSync(join(ws, "CLAUDE.md"), "utf8");
    expect(after.startsWith("# Original\n")).toBe(true);
    expect(after).toContain("## Nuevo");
    saveContextProposal(ws, { target: "CLAUDE.md", mode: "create", text: "## X\n" });
    expect(() => approveContextProposal(ws)).toThrow();
  });

  test("a hand-edited context.md wins over the proposal text", () => {
    const ws = folder({});
    saveContextProposal(ws, { target: "AGENTS.md", mode: "create", text: "## A\nmodelo\n" });
    writeFileSync(join(ws, ".mimi/context-proposal/context.md"), "## A\neditado a mano\n");
    approveContextProposal(ws);
    expect(readFileSync(join(ws, "AGENTS.md"), "utf8")).toContain("editado a mano");
    expect(existsSync(join(ws, ".mimi/context-proposal"))).toBe(false);
  });
});

test("draft prompt carries the inventory, never sensitive file contents; excerpts skip hidden files", () => {
  const ws = folder({ "src/a.ts": "uno\ndos\n", ".env": "SECRETO=valor-que-no-sale", "package.json": "{}" });
  const inv = buildInventory(ws);
  const prompt = draftPrompt(inv, "dev");
  expect(prompt).toContain("propose_context");
  expect(prompt).toContain(".env");
  expect(prompt).not.toContain("valor-que-no-sale");
  const ex = citedExcerpts(ws, "`src/a.ts:1` `.env:1`", inv.sensitive);
  expect(ex).toContain("uno");
  expect(ex).not.toContain("valor-que-no-sale");
});
