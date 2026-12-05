import { expect, test } from "bun:test";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { createApiKeyRoutes } from "../../../src/console/domains/api-keys/routes";
import type { ApiKeyConfig } from "../../../src/console/domains/api-keys/contracts";
import { DrizzleApiKeyAccountOptions, type ApiKeyAccountOption, type ApiKeyAccountOptionsResponse } from "../../../src/console/domains/api-keys/account-policy";
import type { ApiKeyRecord } from "../../../src/persistence/api-key-store";
import { createAccessDecision, type AccessDecision } from "../../../src/security/access-control";

const owner = createAccessDecision({ id: "owner", tenantId: "tenant", scopes: ["dashboard:read"] });
const leaf = (id: string, providerId: string, overrides: Partial<ApiKeyAccountOption> = {}): ApiKeyAccountOption => ({
  id, providerId, label: id, tenantId: "tenant", vendorSessionId: null, vendorSessionLabel: null,
  vendorKeyId: null, vendorGroupId: null, vendorGroupName: null, modelIds: ["gpt-5"], status: "active",
  cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null, ...overrides,
});
const leaves = [
  leaf("xingchi-key", "xingchi", { vendorSessionId: "session", vendorSessionLabel: "Owner" }),
  leaf("disabled-xingchi", "xingchi", { status: "disabled", selectable: false, disabledReason: "account_disabled" }),
  leaf("openai-key", "openai", { label: "Xingchi GPT key", vendorSessionId: "session" }),
  leaf("global-key", "openai", { tenantId: null }),
  leaf("lookalike-key", "xingchi-compatible"),
];
const vendorAccounts = [{ id: "session", label: "Owner", status: "connected" as const }];

function fixture(access: AccessDecision | undefined) {
  const calls: string[] = [];
  const lookups: Array<{ tenantId: string; providerIds: readonly string[] | undefined }> = [];
  const records = new Map<string, ApiKeyRecord>();
  const config: ApiKeyConfig = {
    accessResolver: () => access,
    admissionService: { purgeKey: async () => {} },
    poolLookup: { get: async () => undefined },
    store: {
      list: async () => [],
      get: async (tenantId, id) => { calls.push(`key:${tenantId}:${id}`); return records.get(id); },
      listChildren: async () => [], create: async () => {}, update: async () => undefined, revoke: async () => false,
    },
    accountOptions: {
      list: async (tenantId, providerIds?: readonly string[]) => {
        calls.push(`leaves:${tenantId}`);
        lookups.push({ tenantId, providerIds });
        return providerIds?.length ? leaves.filter(row => providerIds.includes(row.providerId)) : leaves;
      },
      listVendorAccounts: async tenantId => { calls.push(`vendors:${tenantId}`); return vendorAccounts; },
    },
  };
  const app = createApiKeyRoutes(config);
  const request = (query = "") => app.handle(new Request(`http://console.test/api-keys/account-options${query}`));
  return { calls, lookups, records, request };
}

function savedKey(tenantId = "tenant"): ApiKeyRecord {
  return { id: "saved", tenantId, keyMode: "share", keyHash: null, label: "Saved", scopes: ["routing:invoke"], createdAt: new Date(), tokensConsumed: 0, providerAccountAllowlist: ["openai-key", "deleted"] };
}

test("account-options provider filter selects exact leaf provider IDs, not vendor session, label or model", async () => {
  const { request, records, calls, lookups } = fixture(owner);
  records.set("saved", savedKey());
  const response = await request("?keyId=saved&providerIds=xingchi");
  expect(lookups).toEqual([{ tenantId: "tenant", providerIds: ["xingchi"] }]);
  expect(response.status).toBe(200);
  const body = await response.json() as ApiKeyAccountOptionsResponse;
  expect(body.accounts.map(row => row.id)).toEqual(["xingchi-key", "disabled-xingchi"]);
  expect(body.accounts.every(row => row.providerId === "xingchi")).toBe(true);
  expect(body.vendorAccounts).toEqual(vendorAccounts);
  expect(calls).toEqual(["leaves:tenant", "vendors:tenant", "key:tenant:saved"]);
  expect(records.get("saved")?.providerAccountAllowlist).toEqual(["openai-key", "deleted"]);
});

test("account-options repeated providerIds include all selected providers and gate the Xingchi vendor roster", async () => {
  const { request, calls, lookups } = fixture(owner);
  const response = await request("?providerIds=openai&providerIds=xingchi&providerIds=openai");
  expect(lookups).toEqual([{ tenantId: "tenant", providerIds: ["openai", "xingchi"] }]);
  expect(response.status).toBe(200);
  const body = await response.json() as ApiKeyAccountOptionsResponse;
  expect(body.accounts.map(row => row.id)).toEqual(["xingchi-key", "disabled-xingchi", "openai-key", "global-key"]);
  expect(body.vendorAccounts).toEqual(vendorAccounts);
  calls.length = 0;
  const generic = await request("?providerIds=openai");
  expect(generic.status).toBe(200);
  expect(await generic.json()).toMatchObject({ accounts: [leaves[2], leaves[3]], vendorAccounts: [] });
  expect(calls).toEqual(["leaves:tenant"]);
  expect(lookups.at(-1)).toEqual({ tenantId: "tenant", providerIds: ["openai"] });
});

test("account-options does not interpret comma-delimited, blank or unknown IDs as unrestricted filters", async () => {
  for (const providerId of ["xingchi,openai", "", "not-a-provider"]) {
    const { request, calls } = fixture(owner);
    const response = await request(`?providerIds=${encodeURIComponent(providerId)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accounts: [], vendorAccounts: [] });
    expect(calls).toEqual(["leaves:tenant"]);
  }
});

test("account-options without providerIds preserves the full roster and unavailable saved selections", async () => {
  const { request, records, lookups } = fixture(owner);
  records.set("saved", savedKey());
  const response = await request("?keyId=saved");
  expect(lookups).toEqual([{ tenantId: "tenant", providerIds: undefined }]);
  expect(response.status).toBe(200);
  const body = await response.json() as ApiKeyAccountOptionsResponse;
  expect(body.accounts.slice(0, leaves.length)).toEqual(leaves);
  expect(body.accounts.at(-1)).toMatchObject({ id: "deleted", providerId: "unknown", selectable: false });
  expect(body.vendorAccounts).toEqual(vendorAccounts);
});

test("account-options active filters never infer a provider for missing saved selections", async () => {
  const { request, records } = fixture(owner);
  const saved = savedKey();
  records.set("saved", saved);
  const response = await request("?keyId=saved&providerIds=unknown");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ accounts: [], vendorAccounts: [] });
  expect(records.get("saved")).toBe(saved);
  expect(saved.providerAccountAllowlist).toEqual(["openai-key", "deleted"]);
});

test("account-options provider filters preserve auth and tenant guards before reading metadata", async () => {
  const cases: Array<[AccessDecision | undefined, number, string]> = [
    [undefined, 401, "unauthorized"],
    [createAccessDecision({ id: "key", tenantId: "tenant", scopes: ["routing:invoke"] }), 403, "insufficient_scope"],
    [createAccessDecision({ id: "admin", tenantId: null, scopes: ["dashboard:read", "platform:admin"] }), 403, "tenant_required"],
  ];
  for (const [access, status, code] of cases) {
    const { request, calls } = fixture(access);
    const response = await request("?providerIds=xingchi&keyId=saved");
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(calls).toEqual([]);
  }
});

test("account-options provider filters cannot reveal a missing or foreign tenant key", async () => {
  const { request, records } = fixture(owner);
  for (const record of [undefined, savedKey("foreign")]) {
    if (record) records.set("saved", record);
    const response = await request("?keyId=saved&providerIds=xingchi");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "key_not_found" });
  }
});

test("account-options database retrieval combines exact provider IDs with both tenant boundaries", async () => {
  const conditions: SQL[] = [];
  const query = {
    innerJoin: () => query,
    leftJoin: () => query,
    where: (condition: SQL) => { conditions.push(condition); return query; },
    orderBy: async () => [],
  };
  const db = { select: () => ({ from: () => query }) };
  const lookup = new DrizzleApiKeyAccountOptions(db as never);
  await lookup.list("tenant", ["xingchi"]);
  await lookup.list("tenant", ["openai", "xingchi"]);
  await lookup.list("tenant");
  await lookup.list("tenant", []);
  const statements = conditions.map(condition => new PgDialect().sqlToQuery(condition));
  expect(statements[0]?.sql).toContain('"provider_accounts"."provider_id" in ($3)');
  expect(statements[0]?.params).toEqual(["tenant", "tenant", "xingchi"]);
  expect(statements[1]?.sql).toContain('"provider_accounts"."provider_id" in ($3, $4)');
  expect(statements[1]?.params).toEqual(["tenant", "tenant", "openai", "xingchi"]);
  for (const statement of statements) {
    expect(statement.sql).toContain('"provider_accounts"."tenant_id"');
    expect(statement.sql).toContain('"providers"."tenant_id"');
  }
  for (const statement of statements.slice(2)) {
    expect(statement.sql).not.toContain('"provider_id" in');
    expect(statement.params).toEqual(["tenant", "tenant"]);
  }
});
