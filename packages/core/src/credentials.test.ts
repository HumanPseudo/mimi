import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountsFile } from "@harness/shared";

// Never the real ~/.mimi: createModelRuntime writes models.json there.
process.env.MIMI_HOME = mkdtempSync(join(tmpdir(), "mimi-cred-home-"));
process.env.PI_CODING_AGENT_DIR ??= mkdtempSync(join(tmpdir(), "mimi-cred-pi-"));
const { createModelRuntime, credentialProblem } = await import("./session");

describe("credentials", () => {
  test("auth none on a provider whose endpoint is in the cloud is a problem; a local endpoint is not", async () => {
    const accounts: AccountsFile = {
      opencode: { provider: "opencode", auth: "none", models: ["big-pickle"] },
      llama: { provider: "llama", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", models: ["m"] },
    };
    const runtime = await createModelRuntime(accounts);
    expect(credentialProblem(accounts.opencode, runtime)).toContain("opencode está en la nube y pide una clave");
    expect(credentialProblem(accounts.llama, runtime)).toBeNull();
  });
});
