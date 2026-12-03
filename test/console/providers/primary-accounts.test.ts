import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Elysia } from "elysia";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { dbDescribe } from "../../helpers/db-gate";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { models, providerAccounts, providers, tenants } from "../../../src/persistence/schema";
import { DrizzleProviderCatalogStore } from "../../../src/console/providers/catalog/store";
import { createProviderCatalogRoutes } from "../../../src/console/providers/catalog/routes";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import { createDatabaseSnapshotBuilder } from "../../../src/transport/routing/route-catalog";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteSnapshot } from "../../../src/transport/routing/route-model";

dbDescribe("persisted Xingchi primary account API and routing", () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const modelId = `primary-${randomUUID()}`;
  let db: LianRouterDatabase;
  let store: DrizzleProviderCatalogStore;
  let fallbackId: string;
  let primaryId: string;
  let invalidations = 0;
  let app: Elysia;
  let insertedProvider = false;
  beforeAll(async () => {
    db = getDb();
    await db.insert(tenants).values([{ id: tenantId, name: "primary-account-test", status: "active" }, { id: foreignTenantId, name: "foreign-primary-test", status: "active" }]);
    const inserted = await db.insert(providers).values({ id: "xingchi", enabled: true, baseUrl: "https://primary-test.example" }).onConflictDoNothing().returning({ id: providers.id });
    insertedProvider = inserted.length > 0;
    const registry = createDefaultProviderRegistry();
    store = new DrizzleProviderCatalogStore(db, {
      telemetryBuffer: {} as never, bundledModelCatalog: { modelsByProvider: new Map() }, providerRegistry: registry,
      outboundFetchFor: () => { throw new Error("network forbidden in primary account tests"); },
      snapshotInvalidator: { invalidate: async () => 0 },
      dispatchProbe: async () => { throw new Error("paid probes forbidden in primary account tests"); },
    });
    await db.insert(models).values({ providerId: "xingchi", modelId, wireFamily: "chat", endpointPath: "/v1/chat/completions", enabled: true, source: "manual" });
    fallbackId = (await store.createAccount(tenantId, "xingchi", { label: "fallback test", credentialKind: "none", secret: "" })).id;
    primaryId = (await store.createAccount(tenantId, "xingchi", { label: "primary test", credentialKind: "none", secret: "" })).id;
    app = createProviderCatalogRoutes({ store, providerRegistry: registry,
      accessResolver: (request) => ({ id: "test", tenantId: request.headers.get("x-test-tenant") ?? tenantId, scopes: ["providers:read", "providers:write"], admissionIdentity: "test" }),
      snapshotInvalidator: { invalidate: async () => ++invalidations },
    });
  });
  beforeEach(async () => {
    invalidations = 0;
    await db.update(providerAccounts).set({ isPrimary: false, modelCatalog: [], status: "active", label: "primary fixture", cooldownUntil: null, modelCooldowns: {} }).where(inArray(providerAccounts.id, [fallbackId, primaryId]));
  });
  afterAll(async () => {
    await db.delete(tenants).where(eq(tenants.id, tenantId));
    await db.delete(tenants).where(eq(tenants.id, foreignTenantId));
    await db.delete(models).where(eq(models.modelId, modelId));
    if (insertedProvider) await db.delete(providers).where(eq(providers.id, "xingchi"));
  });
  async function patch(accountId: string, body: unknown, tenant = tenantId, providerId = "xingchi") {
    return app.handle(new Request(`https://test/providers/${providerId}/accounts/${accountId}`, { method: "PATCH", headers: { "content-type": "application/json", "x-test-tenant": tenant }, body: JSON.stringify(body) }));
  }
  async function plannedIds() {
    const built = await createDatabaseSnapshotBuilder(db, tenantId)();
    const snapshot: RouteSnapshot = { ...built, revision: 1, created_at: Date.now() };
    return (await new RoutingEngine().plan(`xingchi/${modelId}`, snapshot, tenantId)).candidates.map((candidate) => candidate.provider_account_id);
  }
  test("HTTP marking persists across new store/snapshot reads, omission keeps it, and unmark restores fallback", async () => {
    expect(await plannedIds()).toEqual([fallbackId, primaryId]);
    const marked = await patch(primaryId, { isPrimary: true });
    expect(marked.status).toBe(200);
    expect((await marked.json()).isPrimary).toBe(true);
    expect(invalidations).toBe(1);
    expect(await plannedIds()).toEqual([primaryId, fallbackId]);
    await patch(primaryId, { label: "renamed test" });
    expect((await store.listAccounts(tenantId, "xingchi")).find((row) => row.id === primaryId)?.isPrimary).toBe(true);
    expect((await patch(primaryId, { isPrimary: false })).status).toBe(200);
    expect(await plannedIds()).toEqual([fallbackId, primaryId]);
  });
  test("multiple selections survive independently and model-mismatched primary does not block fallback", async () => {
    await patch(primaryId, { isPrimary: true });
    await patch(fallbackId, { isPrimary: true });
    expect((await store.listAccounts(tenantId, "xingchi")).filter((row) => row.isPrimary)).toHaveLength(2);
    await patch(fallbackId, { isPrimary: false });
    await db.update(providerAccounts).set({ modelCatalog: [{ modelId: "different", endpointPath: "/v1/chat/completions", wireFamily: "chat", syncedAt: new Date().toISOString() }] }).where(eq(providerAccounts.id, primaryId));
    expect(await plannedIds()).toEqual([fallbackId]);
  });
  test("tenant cannot mutate another tenant's primary account", async () => {
    expect((await patch(primaryId, { isPrimary: true })).status).toBe(200);
    const before = invalidations;
    expect((await patch(primaryId, { isPrimary: false }, foreignTenantId)).status).toBe(404);
    expect(invalidations).toBe(before);
    expect((await store.listAccounts(tenantId, "xingchi")).find((row) => row.id === primaryId)?.isPrimary).toBe(true);
    expect((await store.listAccounts(foreignTenantId, "xingchi")).some((row) => row.id === primaryId)).toBe(false);
  });
  test("HTTP rejects malformed fields and other providers rather than silently dropping them", async () => {
    for (const value of [null, "true", 1]) expect((await patch(primaryId, { isPrimary: value })).status).toBe(422);
    expect((await patch(primaryId, { isPrimary: true }, tenantId, "openai")).status).toBe(400);
  });
});
