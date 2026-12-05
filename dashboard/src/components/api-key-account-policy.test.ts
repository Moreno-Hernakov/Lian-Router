import { describe, expect, test } from "bun:test";
import type { ApiKeyAccountOption } from "../lib/contracts";
import { accountSelectionErrors, retainSelectedAccountOptions } from "./api-key-account-policy";

const key = (id: string, session: string | null, group: string | null, providerId = "xingchi"): ApiKeyAccountOption => ({
  id, providerId, label: id, tenantId: "tenant", vendorSessionId: session, vendorSessionLabel: session,
  vendorKeyId: id, vendorGroupId: group, vendorGroupName: group, modelIds: [], status: "active",
  cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null,
});

describe("API key account policy", () => {
  test("marks both keys when one vendor account selects the same authoritative group twice", () => {
    const rows = [key("gpt-a", "one", "gpt"), key("gpt-b", "one", "gpt"), key("astra", "one", "astra")];
    const errors = accountSelectionErrors(rows, rows.map(row => row.id), "one");
    expect(errors["gpt-a"]).toContain("one key per vendor group");
    expect(errors["gpt-b"]).toContain("one key per vendor group");
    expect(errors["astra"]).toBeUndefined();
  });
  test("allows distinct groups within a session and the same group in other sessions", () => {
    const rows = [key("gpt-a", "one", "gpt"), key("astra", "one", "astra"), key("gpt-b", "two", "gpt"), key("generic", null, null, "openai")];
    expect(accountSelectionErrors(rows, rows.map(row => row.id), "two")).toEqual({});
  });
  test("does not turn an empty restricted policy or missing primary into unrestricted access", () => {
    expect(accountSelectionErrors([], [], null).selection).toContain("at least one");
    expect(accountSelectionErrors([key("a", "one", "gpt")], ["a"], "missing").primary).toContain("selected key");
  });
  test("retains missing selected IDs and flags unavailable keys without mutating the roster", () => {
    const rows = [key("a", "one", "gpt")];
    const retained = retainSelectedAccountOptions(rows, ["a", "deleted"]);
    expect(retained.map(row => row.id)).toEqual(["a", "deleted"]);
    expect(retained[1]?.selectable).toBe(false);
    expect(accountSelectionErrors(retained, ["deleted"], null).deleted).toContain("unavailable");
    expect(rows).toHaveLength(1);
  });
});
