import { Client, Sandbox } from "matchlock-sdk";
import type { BashOperations } from "@earendil-works/pi-coding-agent";

/**
 * Network targets are always explicit. Matchlock treats an empty allow-list as
 * "allow everything", so this harness never launches a sandbox without hosts.
 */
export type SandboxConfig = {
  /** OCI image with the lab tooling (for example mi-lab-tools:latest). */
  image: string;
  /** Exact hosts, IPv4 addresses, or scoped patterns such as 192.168.56.* */
  allowHosts: string[];
  /** Required for RFC1918 targets. When omitted it is enabled automatically for private hosts. */
  allowPrivateIps?: boolean;
  cpus?: number;
  memoryMb?: number;
  /** Guest working directory used for every bash call. Default: /workspace */
  workingDir?: string;
  /** Hard VM lifetime in seconds. Default: 900 */
  timeoutSeconds?: number;
  /** Optional DNS resolvers used by the sandbox DNS forwarder. */
  dnsServers?: string[];
  /** Matchlock CLI path. Default: MATCHLOCK_BINARY or "matchlock". */
  binaryPath?: string;
};

export type SandboxInfo = {
  vmId: string;
  image: string;
  allowHosts: string[];
  allowPrivateIps: boolean;
  cpus: number;
  memoryMb: number;
  workingDir: string;
  timeoutSeconds: number;
};

export type SandboxRuntime = {
  info: SandboxInfo;
  operations: BashOperations;
  close(): Promise<void>;
};

const FORBIDDEN_HOSTS = new Set(["*", "*.*", "*.*.*", "*:*"]);

function isPrivateIPv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivatePattern(host: string): boolean {
  if (!host.includes("*")) return isPrivateIPv4(host);
  const probe = host.replace(/\*/g, "0").replace(/\.0$/, ".1");
  return isPrivateIPv4(probe);
}

/**
 * Reject allow-lists that would authorize the whole Internet. Scoped wildcards
 * are accepted, but only when they carry enough address/domain specifics.
 */
export function normalizeAllowHosts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("sandbox_allow_hosts_required");
  }

  const hosts: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") throw new Error("sandbox_allow_host_invalid");
    const host = raw.trim().toLowerCase();
    if (!host) continue;
    if (FORBIDDEN_HOSTS.has(host) || /^\*+$/.test(host)) {
      throw new Error("sandbox_allow_host_forbidden");
    }
    if (host.length > 253 || host.includes("/") || host.includes(":") || /\s/.test(host)) {
      throw new Error("sandbox_allow_host_invalid");
    }

    if (host.includes("*")) {
      const beforeWildcard = host.slice(0, host.indexOf("*"));
      const afterWildcard = host.slice(host.lastIndexOf("*") + 1);
      const leadingWildcard = beforeWildcard === "";
      const trailingWildcard = afterWildcard === "";

      if (leadingWildcard) {
        // *.example.com is scoped by the suffix.
        if (!afterWildcard.includes(".") || afterWildcard.replace(/\./g, "").length < 4) {
          throw new Error("sandbox_allow_host_too_broad");
        }
      } else if (trailingWildcard) {
        // 192.168.56.* is acceptable; 192.168.* and 10.* are not.
        const labels = beforeWildcard.replace(/\.$/, "").split(".").filter(Boolean);
        if (labels.length < 3 && !beforeWildcard.includes(".")) {
          throw new Error("sandbox_allow_host_too_broad");
        }
        if (/^(\d+\.){0,1}\d*\.?$/.test(beforeWildcard) && labels.length < 3) {
          throw new Error("sandbox_allow_host_too_broad");
        }
      }
    }

    if (!hosts.includes(host)) hosts.push(host);
  }

  if (hosts.length === 0) throw new Error("sandbox_allow_hosts_required");
  return hosts;
}

function ipv4ToInt(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

function ipv4InCidr(host: string, cidr: string): boolean {
  const [network, prefixRaw] = cidr.split("/");
  const prefix = Number(prefixRaw);
  const hostInt = ipv4ToInt(host);
  const networkInt = ipv4ToInt(network);
  if (hostInt === null || networkInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return false;
  }
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (hostInt & mask) === (networkInt & mask);
}

/**
 * Every allow-listed host must be declared in targetScope as a whole token
 * (exact host, IP or identical wildcard), an IP inside a declared CIDR, or an
 * `a.b.c.*` pattern whose whole /24 lies inside a declared CIDR. Substrings do
 * not count: scope "192.168.56.10" does not authorize "192.168.56.1".
 */
export function assertAllowHostsWithinScope(allowHosts: string[], targetScope: string): void {
  const tokens = targetScope.toLowerCase().split(/[\s,;()]+/).filter(Boolean);
  const cidrs = tokens.filter((t) => /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(t));

  for (const host of allowHosts) {
    const declared = tokens.includes(host);
    const ipInCidr = !host.includes("*") && cidrs.some((cidr) => ipv4InCidr(host, cidr));
    const subnet = /^((?:\d{1,3}\.){3})\*$/.exec(host);
    const subnetInCidr =
      subnet !== null && cidrs.some((cidr) => Number(cidr.split("/")[1]) <= 24 && ipv4InCidr(`${subnet[1]}0`, cidr));
    if (!declared && !ipInCidr && !subnetInCidr) {
      throw new Error(`sandbox_allow_host_out_of_scope:${host}`);
    }
  }
}

const scopeTokens = (scope: string) => scope.toLowerCase().split(/[\s,;()]+/).filter(Boolean);
const CIDR = /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/**
 * A chained run may only narrow its parent's scope: each token of the child's
 * scope is a token of the parent's, an IP inside a parent CIDR, or a CIDR
 * inside one; each allowed host is one of the parent's, when the parent had a sandbox.
 */
export function assertScopeWithin(
  child: { targetScope: string | null; allowHosts?: string[] },
  parent: { targetScope: string | null; allowHosts?: string[] },
): void {
  if (parent.targetScope) {
    const tokens = scopeTokens(parent.targetScope);
    const cidrs = tokens.filter((t) => CIDR.test(t));
    for (const t of child.targetScope ? scopeTokens(child.targetScope) : []) {
      const inside =
        tokens.includes(t) ||
        (IPV4.test(t) && cidrs.some((c) => ipv4InCidr(t, c))) ||
        (CIDR.test(t) && cidrs.some((c) => Number(t.split("/")[1]) >= Number(c.split("/")[1]) && ipv4InCidr(t.split("/")[0], c)));
      if (!inside) throw new Error(`target_scope_outside_parent:${t}`);
    }
  }
  // A parent without a sandbox (a planner) sets no host ceiling; the scope still applies.
  if (child.allowHosts?.length && parent.allowHosts) {
    const allowed = new Set(parent.allowHosts);
    for (const h of child.allowHosts) if (!allowed.has(h)) throw new Error(`allow_host_outside_parent:${h}`);
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function startSandbox(config: SandboxConfig): Promise<SandboxRuntime> {
  const allowHosts = normalizeAllowHosts(config.allowHosts);
  const cpus = config.cpus ?? 2;
  const memoryMb = config.memoryMb ?? 1024;
  const workingDir = config.workingDir ?? "/workspace";
  const timeoutSeconds = config.timeoutSeconds ?? 900;

  if (!config.image.trim()) throw new Error("sandbox_image_required");
  if (!Number.isFinite(cpus) || cpus <= 0) throw new Error("sandbox_cpus_invalid");
  if (!Number.isFinite(memoryMb) || memoryMb < 128) throw new Error("sandbox_memory_invalid");

  const needsPrivate = allowHosts.some(isPrivatePattern);
  const allowPrivateIps = config.allowPrivateIps ?? needsPrivate;
  if (needsPrivate && config.allowPrivateIps === false) {
    throw new Error("sandbox_private_targets_require_allow_private_ips");
  }

  const sandbox = new Sandbox(config.image)
    .withCPUs(cpus)
    .withMemory(memoryMb)
    .withTimeout(timeoutSeconds)
    .allowHost(...allowHosts);

  if (allowPrivateIps) sandbox.allowPrivateIPs();
  if (config.dnsServers && config.dnsServers.length > 0) sandbox.withDNSServers(...config.dnsServers);

  const client = new Client({
    binaryPath: config.binaryPath ?? process.env.MATCHLOCK_BINARY ?? "matchlock",
  });

  const info: SandboxInfo = {
    vmId: "",
    image: config.image,
    allowHosts,
    allowPrivateIps,
    cpus,
    memoryMb,
    workingDir,
    timeoutSeconds,
  };

  try {
    info.vmId = await client.create(sandbox.options());
    await client.exec(`mkdir -p ${shellQuote(workingDir)}`);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }

  const operations: BashOperations = {
    async exec(command, _cwd, options) {
      const timeoutMs = options.timeout && options.timeout > 0 ? options.timeout * 1000 : undefined;
      try {
        const result = await client.execStream(command, {
          workingDir,
          stdout: (chunk) => options.onData(chunk),
          stderr: (chunk) => options.onData(chunk),
          signal: options.signal,
          timeoutMs,
        });
        return { exitCode: result.exitCode };
      } catch (error) {
        if (options.signal?.aborted) throw new Error("aborted");
        const message = error instanceof Error ? error.message : String(error);
        if (timeoutMs && /timeout|deadline/i.test(message)) {
          throw new Error(`timeout:${options.timeout}`);
        }
        throw error;
      }
    },
  };

  let closed = false;
  return {
    info,
    operations,
    async close() {
      if (closed) return;
      closed = true;
      await client.close().catch(() => undefined);
      await client.remove().catch(() => undefined);
    },
  };
}
