import { describe, expect, test } from "bun:test";
import { createAuthorizationSnapshot, type ApiKeyAuthorizationSnapshot } from "../../../src/security/api-key-auth";
import { RoutingEngine } from "../../../src/transport/routing/router";
import { InMemoryRouteSnapshotService, type RouteCandidate, type RouteSnapshot } from "../../../src/transport/routing/route-model";
import { createDatabaseSnapshotBuilder } from "../../../src/transport/routing/route-catalog";
import { providerAccounts } from "../../../src/persistence/schema";

function leaf(id: string, extra: Partial<RouteCandidate> & { health_status?: string } = {}): RouteCandidate {
  return { provider_id: "xingchi", model_id: "model", wire_family: "chat", endpoint: "/v1/chat/completions", capability_profile: {}, tenant_id: "tenant", provider_account_id: id, vendor_session_id: "vendor-a", vendor_key_id: "key-a", vendor_group_id: "group-a", vendor_session_valid: true, account_model_known: true, ...extra };
}
function snapshot(candidates: readonly RouteCandidate[]): RouteSnapshot {
  return { revision: 1, created_at: Date.now(), candidates, aliases: { tenant: { alias: "model", qualified: "xingchi/model", cli: "other/model" } }, cli_aliases: { tenant: { slot: "xingchi/model" } }, combos: { tenant: { combo: { members: ["other/model", "qualified", "xingchi/second"], strategy: "fallback" } } } };
}
function policy(ids: readonly string[] | null, primary?: string): ApiKeyAuthorizationSnapshot {
  return createAuthorizationSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: ids, ...(primary ? { primary_vendor_session_id: primary } : {}) });
}
const ids = (plan: { candidates: readonly RouteCandidate[] }) => plan.candidates.map(c => c.provider_account_id);
const plan = (engine: RoutingEngine, model: string, snap: RouteSnapshot, auth: ApiKeyAuthorizationSnapshot) => engine.plan(model, snap, "tenant", undefined, false, auth);

describe("selected leaf routing", () => {
  test.each(["model", "xingchi/model", "alias", "qualified"])("filters %s before ambiguity and health", async model => {
    const snap = snapshot([leaf("outside", { provider_id: "other" }), leaf("unselected"), leaf("selected"), leaf("foreign", { tenant_id: "foreign" })]);
    expect(ids(await plan(new RoutingEngine(), model, snap, policy(["selected", "foreign"])))).toEqual(["selected"]);
  });
  test("generic selected accounts work without vendor session metadata", async () => {
    const snap = snapshot([leaf("generic", { provider_id: "other", vendor_session_id: null, vendor_key_id: null, vendor_group_id: null, vendor_session_valid: false }), leaf("outside")]);
    expect(ids(await plan(new RoutingEngine(), "model", snap, policy(["generic"])))).toEqual(["generic"]);
  });
  test("CLI aliases cannot bypass selected leaves", async () => {
    const snap = snapshot([leaf("selected"), leaf("outside")]);
    expect(ids(await new RoutingEngine().plan("slot", snap, "tenant", undefined, true, policy(["selected"])))).toEqual(["selected"]);
  });
  test("combo expansion cannot introduce an unselected fallback", async () => {
    const snap = snapshot([leaf("outside", { provider_id: "other" }), leaf("selected"), leaf("second", { model_id: "second" })]);
    expect(ids(await plan(new RoutingEngine(), "combo", snap, policy(["selected", "second"])))).toEqual(["selected", "second"]);
  });
  test("primary session preference preserves combo member precedence", async () => {
    const snap = snapshot([leaf("generic-first", { provider_id: "other" }), leaf("fallback", { vendor_session_id: "vendor-b" }), leaf("primary-second", { model_id: "second" })]);
    expect(ids(await plan(new RoutingEngine(), "combo", snap, policy(["generic-first", "fallback", "primary-second"], "vendor-a")))).toEqual(["generic-first", "fallback", "primary-second"]);
  });
  test("primary session partitions eligible leaves stably without global primary or rotation overrides", async () => {
    const snap = { ...snapshot([leaf("fallback-1", { vendor_session_id: "vendor-b", is_primary: true }), leaf("primary-1"), leaf("fallback-2", { vendor_session_id: "vendor-b" }), leaf("primary-2")]), providerRouting: { tenant: { xingchi: { enabled: true, strategy: "round_robin" as const, rotateCount: 1, maxInflight: null, bypassProxy: true, systemPrompt: null } } } };
    const auth = policy(["fallback-1", "primary-1", "fallback-2", "primary-2"], "vendor-a");
    const engine = new RoutingEngine();
    for (let i = 0; i < 3; i++) expect(ids(await plan(engine, "model", snap, auth))).toEqual(["primary-1", "primary-2", "fallback-1", "fallback-2"]);
  });
  test("a primary with no matching model or unavailable health never starves selected fallback", async () => {
    const snap = snapshot([leaf("primary-missing", { model_id: "other-model" }), leaf("primary-cooling", { health_status: "cooldown", cooldown_until: Date.now() + 60_000 }), leaf("fallback", { vendor_session_id: "vendor-b" })]);
    expect(ids(await plan(new RoutingEngine(), "model", snap, policy(["primary-missing", "primary-cooling", "fallback"], "vendor-a")))).toEqual(["fallback"]);
  });
  test("restricted routing without a primary preserves selected relative order", async () => {
    const snap = snapshot([leaf("fallback"), leaf("global-primary", { is_primary: true })]);
    expect(ids(await plan(new RoutingEngine(), "model", snap, policy(["fallback", "global-primary"])))).toEqual(["fallback", "global-primary"]);
    expect(ids(await plan(new RoutingEngine(), "model", snap, policy(null)))).toEqual(["global-primary", "fallback"]);
    expect(ids(await new RoutingEngine().plan("model", snap, "tenant"))).toEqual(["global-primary", "fallback"]);
  });
  test("empty selection, missing model and credentialless candidates fail closed with 404", async () => {
    const snap = snapshot([leaf("outside"), leaf("public", { requires_account: false }), leaf("other-model", { model_id: "other-model" })]);
    for (const selected of [[], ["missing"], ["public"], ["other-model"]]) await expect(plan(new RoutingEngine(), "model", snap, policy(selected))).rejects.toMatchObject({ code: "model_not_found", status: 404 });
  });
  test("selected unavailable candidates return 503 rather than widening", async () => {
    const snap = snapshot([leaf("selected", { health_status: "disabled" }), leaf("outside")]);
    await expect(plan(new RoutingEngine(), "model", snap, policy(["selected"]))).rejects.toMatchObject({ code: "accounts_unavailable", status: 503 });
  });
  test("restricted unknown model coverage fails closed but unrestricted compatibility remains", async () => {
    for (const provider_id of ["xingchi", "other"]) {
      const snap = snapshot([leaf("unknown", { provider_id, account_model_known: false })]);
      await expect(plan(new RoutingEngine(), "model", snap, policy(["unknown"]))).rejects.toMatchObject({ status: 404 });
      expect(ids(await new RoutingEngine().plan("model", snap, "tenant"))).toEqual(["unknown"]);
    }
  });
  test("allowed Xingchi ID cannot bypass stale or foreign session linkage or missing metadata", async () => {
    for (const patch of [{ vendor_session_valid: false }, { vendor_session_id: null }, { vendor_key_id: null }, { vendor_group_id: null }]) {
      const snap = snapshot([leaf("selected", patch), leaf("outside")]);
      await expect(plan(new RoutingEngine(), "model", snap, policy(["selected"]))).rejects.toMatchObject({ status: 404 });
    }
  });
});

async function catalogSnapshot(patch: Record<string, unknown> = {}, sessionTenant: string | null = "tenant") {
  const account = { id: "disabled", providerId: "xingchi", tenantId: "tenant", label: "disabled", status: "disabled", isPrimary: true, vendorSessionId: "vendor-a", vendorKeyId: "key-a", vendorGroupId: "group-a", maxInflight: null, networkPoolId: null, bypassProxy: true, cooldownUntil: null, modelCooldowns: null, modelCatalog: [{ modelId: "model", endpointPath: "/v1/chat/completions", wireFamily: "chat", syncedAt: "2026-12-04T00:00:00Z" }], systemPrompt: null, ...patch };
  const db = { select: (columns: Record<string, unknown>) => {
    let rows: unknown[] = [];
    const query = { from: () => query, where: () => query, orderBy: () => query, then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(resolve(rows)) };
    if (columns.id === providerAccounts.id) rows = [account];
    else if ("requiresAccount" in columns) rows = [{ id: "xingchi", tenantId: null, requiresAccount: true }];
    else if ("modalities" in columns) rows = [{ providerId: "xingchi", modelId: "model", wireFamily: "chat", endpointPath: "/v1/chat/completions", modalities: null, reasoning: false, toolCall: false, webSearch: false, enabled: true }];
    else if ("tenantId" in columns && "id" in columns) rows = sessionTenant === null ? [] : [{ id: "vendor-a", tenantId: sessionTenant }];
    return query;
  } };
  const service = new InMemoryRouteSnapshotService(createDatabaseSnapshotBuilder(db as never));
  return await service.getSnapshot();
}

test("catalog retains disabled leaf evidence separately and carries actual vendor session", async () => {
  const snap = await catalogSnapshot();
  expect(snap.candidates.some(c => c.provider_account_id === "disabled")).toBe(false);
  expect(snap.unavailable_candidates?.[0]).toMatchObject({ provider_account_id: "disabled", vendor_session_id: "vendor-a", health_status: "disabled" });
  await expect(plan(new RoutingEngine(), "model", snap, policy(["disabled"]))).rejects.toMatchObject({ code: "accounts_unavailable", status: 503 });
  await expect(new RoutingEngine().plan("model", snap, "tenant")).rejects.toMatchObject({ code: "accounts_unavailable", status: 503 });
});

test("catalog validates current tenant-owned session and authoritative metadata for restricted plans", async () => {
  for (const sessionTenant of ["foreign", null]) {
    const snap = await catalogSnapshot({ status: "active" }, sessionTenant);
    await expect(plan(new RoutingEngine(), "model", snap, policy(["disabled"]))).rejects.toMatchObject({ status: 404 });
    expect(ids(await new RoutingEngine().plan("model", snap, "tenant"))).toEqual(["disabled"]);
  }
  const unknown = await catalogSnapshot({ status: "active", modelCatalog: [] });
  await expect(plan(new RoutingEngine(), "model", unknown, policy(["disabled"]))).rejects.toMatchObject({ status: 404 });
});

test("catalog does not authorize unlinked or metadata-less selected Xingchi leaves", async () => {
  for (const patch of [{ vendorSessionId: null }, { vendorKeyId: null }, { vendorGroupId: null }, { vendorSessionId: "deleted-session" }]) {
    const snap = await catalogSnapshot({ status: "active", ...patch });
    await expect(plan(new RoutingEngine(), "model", snap, policy(["disabled"]))).rejects.toMatchObject({ code: "model_not_found", status: 404 });
  }
});

test("snapshot deeply freezes selected-leaf trust evidence", async () => {
  const service = new InMemoryRouteSnapshotService(async () => ({ candidates: [leaf("selected")], unavailable_candidates: [leaf("disabled")], aliases: { tenant: { alias: "model" } }, combos: {} }));
  const snap = await service.getSnapshot();
  expect(Object.isFrozen(snap.candidates[0])).toBe(true);
  expect(Object.isFrozen(snap.unavailable_candidates?.[0])).toBe(true);
  expect(Object.isFrozen(snap.aliases.tenant)).toBe(true);
});
