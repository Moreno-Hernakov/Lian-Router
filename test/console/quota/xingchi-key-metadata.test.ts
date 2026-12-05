import { afterEach, expect, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { DrizzleProviderCatalogStore } from "../../../src/console/providers/catalog/store";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import { providerAccounts, xingchiVendorSessions } from "../../../src/persistence/schema";
import type { LianRouterDatabase } from "../../../src/persistence/postgres";
import { hashSecret, setCredentialEncryptionKeyForTesting } from "../../../src/security/crypto";
import { ConsoleDomainError } from "../../../src/console/shared/errors";
import { normalizeXingchiVendorId, sanitizeXingchiVendorGroupName, type CreateProviderAccountRequest } from "../../../src/console/providers/catalog/contracts";
import type { XingchiKeyCreationDependencies } from "../../../src/console/quota/xingchi-key-creation";
import * as metadata from "../../../src/console/quota/xingchi-key-import";

const secret = "sk-synthetic-metadata-full-key-123456";
const identity = { vendorKeyId: "key-17", vendorGroupId: "group-3", vendorGroupName: "OpenAI" };
const access = { id: "access", tenantId: "tenant-a", scopes: ["dashboard:write"] as const, admissionIdentity: "owner" };
afterEach(() => setCredentialEncryptionKeyForTesting(undefined));

function persistenceHarness() {
  setCredentialEncryptionKeyForTesting(randomBytes(32));
  const dialect = new PgDialect();
  const rows: Record<string, unknown>[] = [];
  const sessions = [{ id: "session-a", tenantId: "tenant-a", email: "owner@example.test" }];
  const columns: Record<string, string> = { tenant_id: "tenantId", provider_id: "providerId", vendor_session_id: "vendorSessionId", credential_fingerprint: "credentialFingerprint", credential_kind: "credentialKind", id: "id" };
  function matches(row: Record<string, unknown>, condition: SQL) {
    const query = dialect.sqlToQuery(condition);
    return [...query.sql.matchAll(/"(\w+)" = \$(\d+)/g)].every(([, column, parameter]) => row[columns[column!] ?? column!] === query.params[Number(parameter) - 1]);
  }
  const db = {
    select: () => ({ from: (table: unknown) => {
      let selected: Record<string, unknown>[] = [];
      type Rows = Record<string, unknown>[];
      interface Query { where(condition: SQL): Query; limit(count: number): Promise<Rows>; groupBy(): Promise<Rows>; orderBy(): Promise<Rows>; then(resolve: (value: Rows) => unknown): Promise<unknown>; }
      const query: Query = { where: (condition: SQL) => { selected = (table === providerAccounts ? rows : table === xingchiVendorSessions ? sessions : []).filter(row => matches(row, condition)); return query; }, limit: async (count: number) => selected.slice(0, count), groupBy: async () => selected, orderBy: async () => selected, then: (resolve: (value: Record<string, unknown>[]) => unknown) => Promise.resolve(selected).then(resolve) };
      return query;
    } }),
    insert: () => ({ values: (values: Record<string, unknown>) => ({ returning: async () => {
      const row = { id: `account-${rows.length}`, createdAt: new Date(0), maxInflight: null, networkPoolId: null, bypassProxy: false, modelCatalog: [], ...values };
      rows.push(row); return [row];
    } }) }),
    update: () => ({ set: (patch: Record<string, unknown>) => ({ where: (condition: SQL) => ({ returning: async () => {
      const selected = rows.filter(row => matches(row, condition)); for (const row of selected) Object.assign(row, patch); return selected;
    } }) }) }),
  };
  const store = new DrizzleProviderCatalogStore(db as unknown as LianRouterDatabase, {
    telemetryBuffer: {} as never, bundledModelCatalog: { modelsByProvider: new Map() }, providerRegistry: createDefaultProviderRegistry(),
    outboundFetchFor: () => { throw new Error("network forbidden"); }, snapshotInvalidator: { invalidate: async () => 0 },
    dispatchProbe: async () => { throw new Error("paid probes forbidden"); },
  });
  return { store, rows };
}

function serviceHarness(items: readonly unknown[], options: { duplicate?: boolean; allowed?: boolean; reconcile?: "updated" | "unchanged" | "unmatched"; failRefresh?: boolean } = {}) {
  const created: CreateProviderAccountRequest[] = [];
  const reconciled: unknown[] = [];
  let invalidations = 0, fetches = 0;
  const deps: XingchiKeyCreationDependencies = {
    accessResolver: () => access, resolvePeerAddress: () => "127.0.0.1", browserAvailable: true,
    fetcher: Object.assign(async () => { fetches++; return Response.json({ code: 0, data: { items, pages: 1 } }); }, { preconnect: fetch.preconnect }),
    vendorSessions: { list: async () => options.allowed === false ? [] : [{ id: "session-a", email: "owner@example.test", status: "connected", connectedAt: new Date(0).toISOString() }], usableToken: async () => ({ id: "session-a", email: "owner@example.test", access: "synthetic-token", refresh: "", expiresAt: null }) } as unknown as XingchiKeyCreationDependencies["vendorSessions"],
    providerAccounts: {
      createAccount: async () => { throw new Error("public account method must not receive vendor metadata"); },
      createXingchiKeyAccount: async (_tenant, request) => { if (options.duplicate) throw new ConsoleDomainError("provider_account_duplicate", 409, "duplicate"); created.push(request); return { id: "local-account" } as never; },
      reconcileXingchiKeyMetadata: async (tenant, session, value) => { reconciled.push({ tenant, session, ...value }); return options.reconcile ?? "updated"; },
    },
    snapshotInvalidator: { invalidate: async () => { invalidations++; if (options.failRefresh) throw new Error("synthetic refresh failure"); return 1; } },
  };
  return { deps, created, reconciled, counts: () => ({ invalidations, fetches }) };
}

test("metadata import persists canonical vendor key and group IDs without guessing missing groups", async () => {
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: "group-3", group_name: " OpenAI " }, { id: "key-18", key: "sk-synthetic-another-metadata-key-123456", group_name: "Claude" }]);
  expect(await metadata.importXingchiKeys(h.deps, "tenant-a", "session-a", access, { keyIds: ["key-17", "key-18"] })).toMatchObject({ imported: 2 });
  expect(h.created[0]).toMatchObject({ ...identity, vendorSessionId: "session-a", secret });
  expect(h.created[1]).toMatchObject({ vendorKeyId: "key-18", vendorGroupId: null, vendorGroupName: null });
});

test("metadata duplicate import reconciles existing credential rather than creating a second leaf", async () => {
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: "group-3", group_name: "OpenAI" }], { duplicate: true });
  expect(await metadata.importXingchiKeys(h.deps, "tenant-a", "session-a", access, { keyIds: ["key-17"] })).toMatchObject({ imported: 0, duplicates: 1 });
  expect(h.reconciled).toEqual([{ tenant: "tenant-a", session: "session-a", secret, ...identity }]);
  expect(h.counts().invalidations).toBe(1);
});

test("metadata explicit refresh counts authoritative matches and leaves malformed groups unknown", async () => {
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: "group-3", group_name: "OpenAI" }, { id: "key-18", key: "sk-synthetic-other-full-key-123456", group_id: " bad group ", group_name: "Claude" }, { id: "key-19", key: "sk-****-masked", group_id: 3 }]);
  expect(await metadata.refreshXingchiKeyMetadata(h.deps, "tenant-a", "session-a")).toEqual({ updated: 2, unmatched: 0, unavailable: 1 });
  expect(h.reconciled).toEqual([{ tenant: "tenant-a", session: "session-a", secret, ...identity }, { tenant: "tenant-a", session: "session-a", secret: "sk-synthetic-other-full-key-123456", vendorKeyId: "key-18", vendorGroupId: null, vendorGroupName: null }]);
  expect(h.created).toHaveLength(0); expect(h.counts()).toEqual({ fetches: 1, invalidations: 1 });
});

test("metadata refresh enforces tenant session ownership before fetching and reports invalidation failure", async () => {
  const foreign = serviceHarness([], { allowed: false });
  await expect(metadata.refreshXingchiKeyMetadata(foreign.deps, "tenant-a", "foreign")).rejects.toThrow(expect.objectContaining({ code: "not_found" }));
  expect(foreign.counts()).toEqual({ fetches: 0, invalidations: 0 });
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: 3 }], { failRefresh: true });
  expect(await metadata.refreshXingchiKeyMetadata(h.deps, "tenant-a", "session-a")).toMatchObject({ updated: 1, routingRefreshWarning: true });
  expect(await metadata.refreshXingchiKeyMetadata(h.deps, "tenant-a", "session-a")).toMatchObject({ updated: 1 });
});

test("metadata public account creation rejects forged claims while trusted creation persists safe metadata", async () => {
  const { store, rows } = persistenceHarness();
  const request = { secret, credentialKind: "api_key" as const, vendorSessionId: "session-a", ...identity };
  await expect(store.createAccount("tenant-a", "xingchi", request)).rejects.toThrow(expect.objectContaining({ code: "invalid_request" }));
  expect(rows).toHaveLength(0);
  const result = await store.createXingchiKeyAccount("tenant-a", request);
  expect(result).toMatchObject(identity); expect(rows[0]).toMatchObject({ ...identity, credentialFingerprint: hashSecret(secret) });
  expect(JSON.stringify(result)).not.toContain(secret);
  const plain = await store.createAccount("tenant-a", "openai", { secret, credentialKind: "api_key" });
  expect(plain).toMatchObject({ vendorKeyId: null, vendorGroupId: null, vendorGroupName: null });
  await store.updateAccount("tenant-a", "xingchi", result.id, { secret: "sk-synthetic-replacement-full-key-123456" });
  expect(rows[0]).toMatchObject({ vendorKeyId: null, vendorGroupId: null, vendorGroupName: null });
});

test("metadata store rejects invalid context and sanitizes credential-shaped display labels", async () => {
  const { store, rows } = persistenceHarness();
  for (const patch of [{ vendorSessionId: null }, { vendorSessionId: "foreign" }, { credentialKind: "oauth" as const }, { vendorGroupId: "group name" }, { vendorKeyId: "sk-synthetic-credential-shaped-id" }]) {
    await expect(store.createXingchiKeyAccount("tenant-a", { secret, credentialKind: "api_key", vendorSessionId: "session-a", ...identity, ...patch } as never)).rejects.toThrow();
  }
  expect(rows).toHaveLength(0);
  const dto = await store.createXingchiKeyAccount("tenant-a", { secret, credentialKind: "api_key", vendorSessionId: "session-a", ...identity, vendorGroupName: `Bearer ${secret}` });
  expect(dto).toMatchObject({ vendorGroupId: "group-3", vendorGroupName: null });
});

test("metadata legacy reconciliation matches full credential fingerprint plus exact tenant and session only", async () => {
  const { store, rows } = persistenceHarness();
  const legacy = { id: "legacy", providerId: "xingchi", tenantId: "tenant-a", vendorSessionId: "session-a", credentialKind: "api_key", credentialFingerprint: hashSecret(secret), vendorKeyId: null, vendorGroupId: null, vendorGroupName: null, label: "same label" };
  rows.push(legacy, { ...legacy, id: "other-session", vendorSessionId: "session-b" }, { ...legacy, id: "other-tenant", tenantId: "tenant-b" }, { ...legacy, id: "unlinked", vendorSessionId: null }, { ...legacy, id: "other-secret", credentialFingerprint: hashSecret("different") });
  expect(await store.reconcileXingchiKeyMetadata("tenant-a", "session-a", { secret, ...identity })).toBe("updated");
  expect(rows[0]).toMatchObject(identity); for (const row of rows.slice(1)) expect(row.vendorGroupId).toBeNull();
  expect(await store.reconcileXingchiKeyMetadata("tenant-a", "session-a", { secret, ...identity })).toBe("unchanged");
  expect(await store.reconcileXingchiKeyMetadata("tenant-a", "session-a", { secret: "sk-synthetic-unmatched-full-key-123456", ...identity })).toBe("unmatched");
  await expect(store.reconcileXingchiKeyMetadata("tenant-b", "session-a", { secret, ...identity })).rejects.toThrow();
});

test("metadata canonical IDs reject aliases and credential-shaped names never reach display DTOs", async () => {
  for (const value of [" 3", "3 ", "03", "0", 0, -1, 1.2, "group name", "sk-synthetic-key", "Bearer-token", "a/b", {}, Number.MAX_SAFE_INTEGER + 1]) expect(normalizeXingchiVendorId(value)).toBeNull();
  expect(normalizeXingchiVendorId(3)).toBe("3"); expect(normalizeXingchiVendorId("group-3")).toBe("group-3");
  for (const value of ["bad\u0000label", "bad\u202elabel", "<script>", "Bearer " + secret, "leaked " + secret, "x".repeat(101)]) expect(sanitizeXingchiVendorGroupName(value)).toBeNull();
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: 3, groupId: "4", group_name: "OpenAI" }]);
  await metadata.importXingchiKeys(h.deps, "tenant-a", "session-a", access, { keyIds: ["key-17"] });
  expect(h.created[0]).toMatchObject({ vendorKeyId: "key-17", vendorGroupId: null, vendorGroupName: null });
});

test("metadata refresh reports unmatched credentials without creating leaves or invalidating unchanged routes", async () => {
  const h = serviceHarness([{ id: "key-17", key: secret, group_id: 3 }], { reconcile: "unmatched" });
  expect(await metadata.refreshXingchiKeyMetadata(h.deps, "tenant-a", "session-a")).toEqual({ updated: 0, unmatched: 1, unavailable: 0 });
  expect(h.created).toHaveLength(0); expect(h.counts().invalidations).toBe(0);
  const unchanged = serviceHarness([{ id: "key-17", key: secret, group_id: 3 }], { reconcile: "unchanged" });
  expect(await metadata.refreshXingchiKeyMetadata(unchanged.deps, "tenant-a", "session-a")).toEqual({ updated: 0, unmatched: 0, unavailable: 0 });
});
