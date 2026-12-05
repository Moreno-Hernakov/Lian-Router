import { expect, test } from "bun:test";
import { createAuthorizationSnapshot } from "../../../src/security/api-key-auth";
import { runAttemptLoop } from "../../../src/transport/dispatch/attempt-loop";
import { ProxyRequestStateStore } from "../../../src/transport/request/state";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteCandidate, RoutePlan } from "../../../src/transport/routing/route-model";
import { GatewayError } from "../../../src/transport/gateway-error";
import { parseProviderId } from "../../../src/providers/provider-registry";

function candidate(id: string, extra: Partial<RouteCandidate> = {}): RouteCandidate {
  return { provider_id: "xingchi", model_id: "model", wire_family: "chat", endpoint: "/v1/chat/completions", capability_profile: {}, provider_account_id: id, tenant_id: "tenant", vendor_session_id: "vendor-a", vendor_key_id: "key-a", vendor_group_id: "group-a", vendor_session_valid: true, account_model_known: true, ...extra };
}
async function run(candidates: readonly RouteCandidate[], selected: readonly string[], prepare: (c: RouteCandidate) => void, attempt: () => Promise<string> = async () => "ok") {
  const state = new ProxyRequestStateStore().initialize(new Request("https://gateway.test/v1/chat/completions"), Date.now(), 60_000);
  const plan: RoutePlan = { revision: 1, requested_model: "model", resolved_model: "model", provider_id: "xingchi", candidates };
  let admissions = 0;
  try {
    return await runAttemptLoop({ state, deps: { db: {} as never }, candidates, tenantId: "tenant", strictPoolSelection: false,
      leaseSource: { routingEngine: new RoutingEngine(), plan, estimatedInputTokens: 1, estimatedOutputTokens: 1, authorizationSnapshot: createAuthorizationSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: selected }), networkPoolId: undefined,
        admissionService: { admit: async () => { admissions++; return { reservationId: "reservation", apiKeyId: "key", released: false, commitUsage: async () => {}, release: async () => {} }; } } as never },
      prepare: async c => { prepare(c); return { credential: { provider_id: parseProviderId(c.provider_id), credential_kind: "api_key" as const }, adapter: {} }; },
      attempt, exhaustedError: new GatewayError("model_not_found", 404, "no selected route") });
  } finally { state.cleanup(); if (selected.length === 0) expect(admissions).toBe(0); }
}

test("unauthorized leaf is rejected before credential resolution or leases", async () => {
  const resolved: string[] = [];
  await expect(run([candidate("outside")], ["selected"], c => resolved.push(c.provider_account_id!))).rejects.toMatchObject({ code: "model_not_found", status: 404 });
  expect(resolved).toEqual([]);
});
test("explicit empty selection cannot dispatch a credentialless candidate", async () => {
  const resolved: string[] = [];
  await expect(run([candidate("public", { requires_account: false })], [], c => resolved.push(c.provider_account_id!))).rejects.toMatchObject({ code: "model_not_found", status: 404 });
  expect(resolved).toEqual([]);
});
test("retry cannot resolve credentials for an outside fallback", async () => {
  const resolved: string[] = [];
  await expect(run([candidate("selected"), candidate("outside")], ["selected"], c => resolved.push(c.provider_account_id!), async () => { throw new GatewayError("transport_unavailable", 503, "try selected fallback"); })).rejects.toMatchObject({ status: 503 });
  expect(resolved).toEqual(["selected"]);
});
test("generic selected leaves dispatch without vendor metadata", async () => {
  const resolved: string[] = [];
  expect(await run([candidate("generic", { provider_id: "other", vendor_session_id: null, vendor_key_id: null, vendor_group_id: null, vendor_session_valid: false })], ["generic"], c => resolved.push(c.provider_account_id!))).toBe("ok");
  expect(resolved).toEqual(["generic"]);
});

test("selected stale Xingchi binding is rejected before credential resolution", async () => {
  const resolved: string[] = [];
  await expect(run([candidate("selected", { vendor_session_valid: false })], ["selected"], c => resolved.push(c.provider_account_id!))).rejects.toMatchObject({ status: 404 });
  expect(resolved).toEqual([]);
});

test("selected primary failure reaches another selected account but never an outside leaf", async () => {
  const resolved: string[] = [];
  let attempts = 0;
  const result = await run([candidate("primary"), candidate("outside"), candidate("fallback", { vendor_session_id: "vendor-b" })], ["primary", "fallback"], c => resolved.push(c.provider_account_id!), async () => {
    if (attempts++ === 0) throw new GatewayError("transport_unavailable", 503, "selected primary unavailable");
    return "fallback-result";
  });
  expect(result).toBe("fallback-result");
  expect(resolved).toEqual(["primary", "fallback"]);
});
