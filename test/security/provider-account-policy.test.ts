import { expect, test } from "bun:test";
import { createAuthorizationSnapshot, freezeSnapshot } from "../../src/security/api-key-auth";

test("account policy is copied and frozen without widening an empty selection", () => {
  const selected = ["leaf-a"];
  const policy = createAuthorizationSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: selected, primary_vendor_session_id: "vendor-a" });
  selected.push("outside");
  expect(policy.provider_account_allowlist).toEqual(["leaf-a"]);
  expect(Object.isFrozen(policy.provider_account_allowlist)).toBe(true);
  expect(Object.isFrozen(policy)).toBe(true);
  expect(policy.primary_vendor_session_id).toBe("vendor-a");
  expect(freezeSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: [] }).provider_account_allowlist).toEqual([]);
  expect(createAuthorizationSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: null }).provider_account_allowlist).toBeNull();
});
