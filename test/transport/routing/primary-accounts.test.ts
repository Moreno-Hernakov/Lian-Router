import { describe, expect, test } from "bun:test";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteCandidate, RouteSnapshot, ProviderRoutingSetting } from "../../../src/transport/routing/route-model";

function account(id: string, primary = false, extra: Partial<RouteCandidate> = {}): RouteCandidate {
  return { provider_id: "xingchi", model_id: "model", wire_family: "chat", endpoint: "/v1/chat/completions", capability_profile: {}, provider_account_id: id, tenant_id: "tenant", is_primary: primary, ...extra };
}
function snapshot(candidates: readonly RouteCandidate[], strategy?: "fallback" | "round_robin", rotateCount = 1): RouteSnapshot {
  const setting: ProviderRoutingSetting = { strategy: strategy ?? "fallback", rotateCount, enabled: true, maxInflight: null, bypassProxy: true, systemPrompt: null };
  return { revision: 1, created_at: Date.now(), candidates, aliases: {}, combos: {}, ...(strategy ? { providerRouting: { tenant: { xingchi: setting } } } : {}) };
}
const ids = (plan: { candidates: readonly RouteCandidate[] }) => plan.candidates.map((candidate) => candidate.provider_account_id);

describe("Xingchi primary account tiers", () => {
  test.each([undefined, "fallback", "round_robin"] as const)("primaries precede all fallback accounts with %s routing", async (strategy) => {
    const engine = new RoutingEngine();
    const snap = snapshot([account("f1"), account("p1", true), account("f2"), account("p2", true)], strategy);
    expect(ids(await engine.plan("xingchi/model", snap, "tenant"))).toEqual(["p1", "p2", "f1", "f2"]);
    expect(ids(await engine.plan("xingchi/model", snap, "tenant"))).toEqual(strategy === "round_robin" ? ["p2", "p1", "f1", "f2"] : ["p1", "p2", "f1", "f2"]);
  });
  test("no primary retains existing round robin", async () => {
    const engine = new RoutingEngine();
    const snap = snapshot([account("f1"), account("f2")], "round_robin");
    expect(ids(await engine.plan("model", snap, "tenant"))).toEqual(["f1", "f2"]);
    expect(ids(await engine.plan("model", snap, "tenant"))).toEqual(["f2", "f1"]);
  });
  test("unhealthy, other-model and other-tenant primaries never block fallback", async () => {
    const snap = snapshot([account("cool", true, { health_status: "cooldown", cooldown_until: Date.now() + 60_000 } as Partial<RouteCandidate>), account("other-model", true, { model_id: "other" }), account("foreign", true, { tenant_id: "other" }), account("fallback")]);
    expect(ids(await new RoutingEngine().plan("model", snap, "tenant"))).toEqual(["fallback"]);
  });
  test("primary capacity exhaustion reserves fallback", async () => {
    const engine = new RoutingEngine();
    const snap = snapshot([account("fallback"), account("primary", true, { max_inflight: 1 })]);
    const plan = await engine.plan("model", snap, "tenant");
    const first = await engine.reserve(plan);
    const second = await engine.reserve(plan);
    expect(first.candidate.provider_account_id).toBe("primary");
    expect(second.candidate.provider_account_id).toBe("fallback");
    await engine.release(first); await engine.release(second);
  });
  test("fallback round robin advances only on fallback attempts and respects rotateCount", async () => {
    const engine = new RoutingEngine();
    const snap = snapshot([account("f1"), account("f2"), account("primary", true)], "round_robin", 2);
    for (let i = 0; i < 5; i++) {
      const plan = await engine.plan("model", snap, "tenant");
      const lease = await engine.reserve({ ...plan, candidates: [plan.candidates[0]!] });
      await engine.release(lease);
    }
    for (const expected of ["f1", "f1", "f2", "f2", "f1"]) {
      const plan = await engine.plan("model", snap, "tenant");
      expect(plan.candidates[1]?.provider_account_id).toBe(expected);
      const lease = await engine.reserve({ ...plan, candidates: [plan.candidates[1]!] });
      await engine.release(lease);
    }
    const plan = await engine.plan("model", snap, "tenant");
    for (const candidate of plan.candidates.slice(1)) {
      const lease = await engine.reserve({ ...plan, candidates: [candidate] });
      await engine.release(lease);
    }
    expect((await engine.plan("model", snap, "tenant")).candidates[1]?.provider_account_id).toBe("f2");
  });
  test("primary selection never changes combo/provider precedence", async () => {
    const other = account("other", false, { provider_id: "other", model_id: "other-model" });
    const snap = { ...snapshot([account("fallback"), account("primary", true), other]), combos: { tenant: { combo: { members: ["other/other-model", "xingchi/model"], strategy: "fallback" as const } } } };
    expect(ids(await new RoutingEngine().plan("combo", snap, "tenant"))).toEqual(["other", "primary", "fallback"]);
  });
  test("cooling primary keeps fallback rotation independent from another tenant", async () => {
    const engine = new RoutingEngine();
    const snap = snapshot([account("f1"), account("f2"), account("primary", true, { health_status: "cooldown", cooldown_until: Date.now() + 60_000 } as Partial<RouteCandidate>)], "round_robin");
    for (const expected of ["f1", "f2", "f1"]) {
      const plan = await engine.plan("model", snap, "tenant");
      expect(plan.candidates[0]?.provider_account_id).toBe(expected);
      const lease = await engine.reserve(plan); await engine.release(lease);
    }
    const otherSnapshot = { ...snap, candidates: snap.candidates.map((candidate) => ({ ...candidate, tenant_id: "other" })), providerRouting: { other: snap.providerRouting!.tenant! } };
    expect((await engine.plan("model", otherSnapshot, "other")).candidates[0]?.provider_account_id).toBe("f1");
  });
});
