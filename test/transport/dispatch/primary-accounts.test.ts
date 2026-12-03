import { beforeEach, describe, expect, test } from "bun:test";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteCandidate, RouteSnapshot } from "../../../src/transport/routing/route-model";
import { handleProviderProxyRequest } from "../../../src/transport/dispatch/proxy-request";
import { clearConsoleSettingsCacheForTests } from "../../../src/transport/dispatch/attempt-finalize";
import { ProxyRequestStateStore } from "../../../src/transport/request/state";
import { GatewayError } from "../../../src/transport/gateway-error";
import type { CanonicalEvent } from "../../../src/transport/canonical-model";
import type { ProviderAdapter } from "../../../src/providers/provider-registry";
import { resolveProviderId } from "../../../src/providers/provider-registry";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { providerAccounts } from "../../../src/persistence/schema";

beforeEach(() => clearConsoleSettingsCacheForTests());
describe("Xingchi primary dispatch failover", () => {
  test.each(["retryable", "capacity", "success", "terminal"] as const)("real planned dispatch handles %s primary without bypassing fallback policy", async (mode) => {
    const candidates: RouteCandidate[] = ["fallback", "primary"].map((id) => ({ provider_id: "xingchi", model_id: "model", endpoint: "/v1/chat/completions", wire_family: "chat", capability_profile: {}, provider_account_id: id, tenant_id: "tenant", is_primary: id === "primary", ...(mode === "capacity" && id === "primary" ? { max_inflight: 0 } : {}) }));
    const snapshot: RouteSnapshot = { revision: 1, created_at: Date.now(), candidates, aliases: {}, combos: {} };
    const engine = new RoutingEngine();
    const plan = await engine.plan("xingchi/model", snapshot, "tenant");
    const stateStore = new ProxyRequestStateStore();
    const request = new Request("https://gateway.test/v1/chat/completions", { method: "POST" });
    const state = stateStore.initialize(request, Date.now(), 60_000);
    state.preparedRequest = {
      canonicalRequest: { model: "xingchi/model", messages: [], generation_controls: {}, stream: false, source_surface: "chat" },
      authorization: { id: "key", tenantId: "tenant", scopes: [], snapshot: { api_key_id: "key", tenant_id: "tenant" } },
      candidate: plan.candidates[0]!, eligibleRouteCandidates: plan.candidates, plan,
      estimatedInputTokens: 1, estimatedOutputTokens: 1, deadlineMs: Date.now() + 60_000, routingEngine: engine,
      admissionService: { admit: async () => ({ reservationId: "test", apiKeyId: "key", released: false, commitUsage: async () => {}, release: async () => {} }) } as never,
    };
    const attempts: string[] = [];
    const dialect = new PgDialect();
    const db = { select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => ({ limit: async () => {
      if (table !== providerAccounts) return [];
      const params = dialect.sqlToQuery(predicate).params;
      const id = params.find((value) => value === "primary" || value === "fallback");
      if (typeof id !== "string") throw new Error("credential query must identify the requested account");
      return [{ id, providerId: "xingchi", credentialKind: "none", credentialCiphertext: null }];
    } }) }) }) };
    const adapter: ProviderAdapter = {
      provider_id: resolveProviderId("xingchi"),
      dispatch: async function* (_request, _candidate, context): AsyncGenerator<CanonicalEvent> {
        const id = context.credential.account_id;
        if (!id) throw new Error("test dispatch requires an account identity");
        attempts.push(id);
        if (id === "primary" && mode === "retryable") throw new GatewayError("platform_unavailable", 503, "test unavailable");
        if (id === "primary" && mode === "terminal") throw new GatewayError("invalid_request", 400, "test refusal");
        yield { type: "content_delta", sequence_number: 1, content: { kind: "text", text: `served:${id}` } };
        yield { type: "terminal", sequence_number: 2, state: "complete", usage: { input_tokens: 1, cached_input_tokens: 0, cache_write_tokens: 0, uncached_input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, estimated_cost: 0 } };
      },
    };
    try {
      const responsePromise = handleProviderProxyRequest(request, {
        db: db as never, providerAdapters: new Map([["xingchi", adapter]]), stateStore,
        byokUpstreamHosts: new Map([["xingchi", { hostname: "primary-test.example", port: 443 }]]),
        networkBindingFactory: {
          resolve: async () => ({ hostname: "primary-test.example", resolvedAddress: "192.0.2.1" }),
          fetch: () => async () => { throw new Error("network forbidden in primary dispatch tests"); },
        } as never,
      });
      if (mode === "terminal") {
        await expect(responsePromise).rejects.toMatchObject({ code: "invalid_request", status: 400 });
      } else {
        const response = await responsePromise;
        expect(response.status).toBe(200);
        expect(await response.text()).toContain(`served:${mode === "success" ? "primary" : "fallback"}`);
      }
      expect(attempts).toEqual(mode === "retryable" ? ["primary", "fallback"] : mode === "capacity" ? ["fallback"] : ["primary"]);
    } finally { state.cleanup(); }
  });
});
