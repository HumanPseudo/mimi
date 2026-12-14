/**
 * Smoke test for the Matchlock-backed bash tool.
 *
 * Usage:
 *   bun run --cwd apps/api sandbox:smoke
 *
 * Requires the `matchlock` CLI and KVM. This does not call an LLM; it exercises
 * the exact BashOperations that the Pi bash tool uses when a sandbox is attached.
 */
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  assertAllowHostsWithinScope,
  normalizeAllowHosts,
  startSandbox,
} from "@harness/sandbox";

const image = process.env.MIMI_SANDBOX_IMAGE ?? "alpine:latest";
const allowHosts = ["192.0.2.1"]; // TEST-NET-1: authorized but unreachable, never "*".

function fail(message: string): never {
  throw new Error(message);
}

for (const unsafe of [["*"], ["*.*"], ["10.*"]]) {
  try {
    normalizeAllowHosts(unsafe);
    fail(`unsafe allowlist accepted: ${unsafe.join(",")}`);
  } catch {
    // expected
  }
}

assertAllowHostsWithinScope(["192.168.56.10"], "192.168.56.0/24 (local lab)");
assertAllowHostsWithinScope(["192.168.56.*"], "192.168.56.0/24 (local lab)");
try {
  assertAllowHostsWithinScope(["192.168.57.10"], "192.168.56.0/24 (local lab)");
  fail("out-of-scope host accepted");
} catch {
  // expected
}

const runtime = await startSandbox({
  image,
  allowHosts,
  allowPrivateIps: false,
  cpus: 1,
  memoryMb: 512,
  timeoutSeconds: 120,
});

try {
  const bash = createBashToolDefinition(runtime.info.workingDir, {
    operations: runtime.operations,
    exposeSessionEnvironment: false,
  });
  const run = async (command: string) => {
    const result = await bash.execute(`smoke_${Date.now()}`, { command }, undefined, undefined, {} as any);
    const text = result.content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("\n");
    return { text, isError: Boolean(result.isError), exitCode: (result.structuredContent as { exit_code?: number } | undefined)?.exit_code };
  };

  const identity = await run("hostname; id -u; cat /etc/os-release | head -1");
  if (!/Alpine|Debian|Kali/.test(identity.text)) fail(`unexpected guest identity:\n${identity.text}`);

  const blocked = await run(
    "if command -v curl >/dev/null 2>&1; then curl -fsS --max-time 3 http://example.com >/dev/null 2>&1; else wget -T 3 -qO- http://example.com >/dev/null 2>&1; fi",
  );
  if (!blocked.isError && blocked.exitCode === 0) fail("egress to example.com was not blocked");
  if (blocked.exitCode === 127) fail("no curl or wget in the guest; cannot verify egress");

  console.log(`sandbox smoke: OK (${runtime.info.vmId}, ${runtime.info.image})`);
  console.log(identity.text.trim());
  console.log(`blocked egress exit=${blocked.exitCode}`);
} finally {
  await runtime.close();
}
