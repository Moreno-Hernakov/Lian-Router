import { expect, test } from "bun:test";
import { filterShareModelsForAccountPolicy } from "../../../src/console/share/share-router";
import type { RouteSnapshot } from "../../../src/transport/routing/route-model";
const snapshot: RouteSnapshot = { revision: 1, created_at: 0, aliases: { tenant: { public: "openai/gpt-5" } }, combos: { tenant: { mix: { strategy: "fallback", members: ["openai/gpt-5", "openai/other"] } } }, candidates: [{ provider_id: "openai", model_id: "gpt-5", endpoint: "/v1/chat/completions", wire_family: "chat", capability_profile: {}, tenant_id: "tenant", provider_account_id: "selected", account_model_known: true }, { provider_id: "openai", model_id: "other", endpoint: "/v1/chat/completions", wire_family: "chat", capability_profile: {}, tenant_id: "tenant", provider_account_id: "outside", account_model_known: true }] };
test("public model projection advertises only selected leaves including alias/combo resolution", async () => {
  expect(await filterShareModelsForAccountPolicy(["openai/gpt-5", "openai/other", "public", "mix"], snapshot, { api_key_id: "template", tenant_id: "tenant", provider_account_allowlist: ["selected"] })).toEqual(["openai/gpt-5", "public", "mix"]);
  expect(await filterShareModelsForAccountPolicy(["openai/gpt-5"], snapshot, { api_key_id: "template", tenant_id: "tenant", provider_account_allowlist: [] })).toEqual([]);
});
