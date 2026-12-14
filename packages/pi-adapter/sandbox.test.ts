import { expect, test } from "bun:test";
import { assertAllowHostsWithinScope } from "./sandbox";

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
