import { expect, test } from "bun:test";
import { createAuthorizationSnapshot, type ResolvedApiKey } from "../../../src/security/api-key-auth";
import { ProxyRequestPreparer } from "../../../src/transport/request/preparer";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteCandidate } from "../../../src/transport/routing/route-model";
import type { CanonicalRequest } from "../../../src/transport/canonical-model";

const candidates: RouteCandidate[] = ["outside", "selected"].map(id => ({ provider_id: "codex", model_id: "model", wire_family: "responses", endpoint: "/backend-api/codex/responses", capability_profile: {}, provider_account_id: id, tenant_id: "tenant", account_model_known: true }));
const authorization: ResolvedApiKey = { id: "key", tenantId: "tenant", scopes: ["routing:invoke"], snapshot: createAuthorizationSnapshot({ api_key_id: "key", tenant_id: "tenant", provider_account_allowlist: ["selected"] }) };
function preparer() { return new ProxyRequestPreparer({ routingEngine: new RoutingEngine(), snapshotService: { getSnapshot: async () => ({ revision: 1, created_at: Date.now(), candidates, aliases: {}, combos: {} }) } as never, admissionService: {} as never }); }

test("native compact plans only selected Codex leaves", async () => {
  const prepared = await preparer().prepareNativeCompact({ model: "model", authorization });
  expect(prepared.candidates.map(c => c.provider_account_id)).toEqual(["selected"]);
  expect(prepared.plan.candidates).toEqual(prepared.candidates);
});
test("canonical preparation passes the account policy into planning", async () => {
  const request = { model: "model", messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], generation_controls: {}, tools: [], stream: false, system: [] } as unknown as CanonicalRequest;
  const prepared = await preparer().prepare({ canonicalRequest: request, authorization, deadlineMs: Date.now() + 60_000 });
  expect(prepared.eligibleRouteCandidates.map(c => c.provider_account_id)).toEqual(["selected"]);
});
