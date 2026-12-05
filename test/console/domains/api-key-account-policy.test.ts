import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApiKeyOperations } from "../../../src/console/domains/api-keys/routes";
import { createAccessDecision } from "../../../src/security/access-control";
import { setCredentialEncryptionKeyForTesting } from "../../../src/security/crypto";
import type { ApiKeyRecord, ApiKeyStore } from "../../../src/persistence/api-key-store";
import { DrizzleApiKeyAccountOptions, type ApiKeyAccountOption } from "../../../src/console/domains/api-keys/account-policy";

const access = createAccessDecision({ id: "owner", tenantId: "tenant", scopes: ["dashboard:read", "dashboard:write"] });
const option = (id: string, session: string | null, group: string | null, overrides: Partial<ApiKeyAccountOption> = {}): ApiKeyAccountOption => ({ id, providerId: session ? "xingchi" : "openai", label: id, tenantId: "tenant", vendorSessionId: session, vendorSessionLabel: session, vendorKeyId: session ? `vendor-${id}` : null, vendorGroupId: group, vendorGroupName: group, modelIds: ["gpt-5"], status: "active", cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null, ...overrides });
function fixture(accounts = [option("gpt", "session-a", "gpt"), option("astra", "session-a", "astra"), option("gpt-duplicate", "session-a", "gpt"), option("gpt-b", "session-b", "gpt"), option("generic", null, null)]) {
  const records = new Map<string, ApiKeyRecord>();
  const store: ApiKeyStore = { list: async () => [...records.values()], get: async (_tenant, id) => records.get(id), listChildren: async () => [], create: async record => { records.set(record.id, record); }, update: async (_tenant, id, patch) => { const old = records.get(id); if (!old) return undefined; const row = { ...old, ...patch } as ApiKeyRecord; records.set(id, row); return row; }, revoke: async () => true };
  return { records, operations: createApiKeyOperations({ store, accessResolver: () => access, admissionService: { purgeKey: async () => {} }, poolLookup: { get: async () => undefined }, accountOptions: { list: async () => accounts, listVendorAccounts: async () => [{ id: "empty-session", label: "No imported keys", status: "needs_login" as const }] }, refreshAccountMetadata: async () => ({ updated: 1, unmatched: 0, unavailable: 0 }) }) };
}
beforeAll(() => setCredentialEncryptionKeyForTesting(Buffer.alloc(32, 9)));
afterAll(() => setCredentialEncryptionKeyForTesting(undefined));

test("copies a distinct-group account policy to key response and persistence", async () => {
  const { operations, records } = fixture();
  const key = await operations.createKey(access, { keyMode: "share", providerAccountAllowlist: ["gpt", "astra"], primaryVendorSessionId: "session-a" });
  expect(key.providerAccountAllowlist).toEqual(["gpt", "astra"]);
  expect(key.primaryVendorSessionId).toBe("session-a");
  expect(records.get(key.id)?.providerAccountAllowlist).toEqual(["gpt", "astra"]);
});
test("rejects same vendor group within one session but permits it across sessions", async () => {
  const { operations } = fixture();
  await expect(operations.createKey(access, { keyMode: "share", providerAccountAllowlist: ["gpt", "gpt-duplicate"] })).rejects.toMatchObject({ code: "duplicate_vendor_group" });
  await expect(operations.createKey(access, { keyMode: "share", providerAccountAllowlist: ["gpt", "gpt-b"] })).resolves.toMatchObject({ providerAccountAllowlist: ["gpt", "gpt-b"] });
});
test("permits generic groupless leaves and preserves explicit deny-all", async () => {
  const { operations } = fixture();
  expect((await operations.createKey(access, { providerAccountAllowlist: ["generic"] })).providerAccountAllowlist).toEqual(["generic"]);
  expect((await operations.createKey(access, { providerAccountAllowlist: [] })).providerAccountAllowlist).toEqual([]);
});
test("rejects injected, unknown, foreign and unavailable leaves or outside primary", async () => {
  for (const accounts of [[], [option("gpt", "session-a", null, { selectable: false, disabledReason: "vendor_group_unknown" })], [option("gpt", "session-a", "gpt", { tenantId: "foreign" })]]) {
    await expect(fixture(accounts).operations.createKey(access, { providerAccountAllowlist: ["gpt"] })).rejects.toMatchObject({ code: "invalid_account_selection" });
  }
  await expect(fixture().operations.createKey(access, { providerAccountAllowlist: ["gpt"], primaryVendorSessionId: "session-b" })).rejects.toMatchObject({ code: "invalid_primary_account" });
});
test("editing unrelated fields preserves old policy; explicit null clears it", async () => {
  const { operations } = fixture();
  const key = await operations.createKey(access, { keyMode: "share", providerAccountAllowlist: ["gpt"], primaryVendorSessionId: "session-a" });
  const updated = await operations.updateKey(access, key.id, { label: "renamed" });
  expect(updated.providerAccountAllowlist).toEqual(["gpt"]);
  expect(updated.primaryVendorSessionId).toBe("session-a");
  const cleared = await operations.updateKey(access, key.id, { providerAccountAllowlist: null, primaryVendorSessionId: null });
  expect(cleared.providerAccountAllowlist ?? null).toBeNull();
  expect(cleared.primaryVendorSessionId ?? null).toBeNull();
});
test("owner options preserve missing selected IDs as unavailable", async () => {
  const { operations, records } = fixture();
  records.set("old", { id: "old", tenantId: "tenant", keyMode: "share", keyHash: null, label: "old", scopes: ["routing:invoke"], createdAt: new Date(), tokensConsumed: 0, providerAccountAllowlist: ["deleted"] });
  const result = await operations.listAccountOptions(access, "old");
  expect(result.accounts.find(row => row.id === "deleted")).toMatchObject({ selectable: false, disabledReason: "account_deleted" });
  expect(result.vendorAccounts).toEqual([{ id: "empty-session", label: "No imported keys", status: "needs_login" }]);
});
test("global generic leaves are allowed but provider exclusions cannot be widened", async () => {
  const { operations } = fixture([option("global", null, null, { tenantId: null })]);
  expect((await operations.createKey(access, { providerAccountAllowlist: ["global"], providerAllowlist: ["openai"] })).providerAccountAllowlist).toEqual(["global"]);
  await expect(operations.createKey(access, { providerAccountAllowlist: ["global"], providerAllowlist: ["xingchi"] })).rejects.toMatchObject({ code: "invalid_account_selection" });
});
test("resubmitting unchanged stale policy preserves notes without widening", async () => {
  const { operations, records } = fixture([]);
  records.set("old", { id: "old", tenantId: "tenant", keyMode: "share", keyHash: null, label: "old", scopes: ["routing:invoke"], createdAt: new Date(), tokensConsumed: 0, providerAccountAllowlist: ["deleted"] });
  expect(await operations.updateKey(access, "old", { notesBody: "updated", providerAccountAllowlist: ["deleted"] })).toMatchObject({ notesBody: "updated", providerAccountAllowlist: ["deleted"] });
  await expect(operations.updateKey(access, "old", { providerAccountAllowlist: ["injected"] })).rejects.toMatchObject({ code: "invalid_account_selection" });
});
test("explicit refresh returns safe accounts and exact counts", async () => {
  expect(await fixture().operations.refreshAccountOptions(access, "session-a")).toMatchObject({ updated: 1, unmatched: 0, unavailable: 0, accounts: expect.any(Array) });
});

test("unknown model catalogs do not disable generic or verified Xingchi picker rows", async () => {
  const rows = [option("generic", null, null), option("verified", "session-a", "gpt")].map(row => ({ ...row, modelCatalog: [], providerEnabled: true, hasCredential: true, credentialKind: "api_key" }));
  const query = { innerJoin: () => query, leftJoin: () => query, where: () => query, orderBy: async () => rows };
  const db = { select: () => ({ from: () => query }) };
  const result = await new DrizzleApiKeyAccountOptions(db as never).list("tenant");
  expect(result.map(row => ({ selectable: row.selectable, modelIds: row.modelIds }))).toEqual([{ selectable: true, modelIds: [] }, { selectable: true, modelIds: [] }]);
});

test("passive vendor roster includes zero-leaf and needs-login sessions without vendor calls", async () => {
  const sessions = [{ id: "empty-session", label: "Private owner account", expiresAt: new Date(Date.now() + 60_000) }, { id: "expired-session", label: "Expired owner account", expiresAt: null }];
  const query = { where: () => query, orderBy: async () => sessions };
  const db = { select: () => ({ from: () => query }) };
  const result = await new DrizzleApiKeyAccountOptions(db as never).listVendorAccounts("tenant");
  expect(result).toEqual([{ id: "empty-session", label: "Private owner account", status: "connected" }, { id: "expired-session", label: "Expired owner account", status: "needs_login" }]);
});
