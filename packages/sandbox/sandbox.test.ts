import { describe, expect, test } from "bun:test";
import { assertAllowHostsWithinScope, assertScopeWithin } from "./sandbox";

const ok = (hosts: string[], scope: string) => {
  try {
    assertAllowHostsWithinScope(hosts, scope);
    return true;
  } catch {
    return false;
  }
};

test("hosts must be declared as whole tokens, not substrings", () => {
  expect(ok(["192.168.56.10"], "192.168.56.10 (lab)")).toBe(true);
  expect(ok(["192.168.56.1"], "192.168.56.10 (lab)")).toBe(false); // the old substring bug
  expect(ok(["192.168.56.*"], "192.168.56.10 (lab)")).toBe(false); // wildcard wider than scope
  expect(ok(["10.0.0.1"], "110.0.0.10")).toBe(false);
  expect(ok(["lab.local"], "web.lab.local")).toBe(false);
  expect(ok(["lab.local", "10.0.0.5"], "lab.local, 10.0.0.5")).toBe(true);
  expect(ok(["*.lab.local"], "*.lab.local")).toBe(true);
});

test("CIDRs cover exact IPs and whole /24 wildcards", () => {
  expect(ok(["192.168.56.10"], "192.168.56.0/24 (local lab)")).toBe(true);
  expect(ok(["192.168.56.*"], "192.168.56.0/24 (local lab)")).toBe(true);
  expect(ok(["192.168.57.10"], "192.168.56.0/24 (local lab)")).toBe(false);
  expect(ok(["192.168.56.*"], "192.168.56.0/25")).toBe(false); // /25 is narrower than the wildcard
  expect(ok(["10.1.2.*"], "10.0.0.0/8")).toBe(true);
});

describe("assertScopeWithin", () => {
  const parent = { targetScope: "lab 10.0.0.0/24, web.lab.test", allowHosts: ["10.0.0.5", "web.lab.test"] };
  test("child may narrow or inherit", () => {
    expect(() => assertScopeWithin({ targetScope: null }, parent)).not.toThrow();
    expect(() => assertScopeWithin({ targetScope: "10.0.0.5 web.lab.test", allowHosts: ["10.0.0.5"] }, parent)).not.toThrow();
    expect(() => assertScopeWithin({ targetScope: "10.0.0.0/28" }, parent)).not.toThrow();
    // planner (no sandbox) → executor: hosts limited only by the scope
    expect(() => assertScopeWithin({ targetScope: null, allowHosts: ["10.0.0.9"] }, { targetScope: parent.targetScope })).not.toThrow();
  });
  test("child may not widen", () => {
    expect(() => assertScopeWithin({ targetScope: "10.0.1.5" }, parent)).toThrow("target_scope_outside_parent:10.0.1.5");
    expect(() => assertScopeWithin({ targetScope: "10.0.0.0/16" }, parent)).toThrow("target_scope_outside_parent");
    expect(() => assertScopeWithin({ targetScope: "evil.test" }, parent)).toThrow("target_scope_outside_parent");
    expect(() => assertScopeWithin({ targetScope: null, allowHosts: ["10.0.0.6"] }, parent)).toThrow("allow_host_outside_parent:10.0.0.6");
  });
});
