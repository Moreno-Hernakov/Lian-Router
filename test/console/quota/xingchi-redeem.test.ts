import { expect, test } from "bun:test";
import { createAccountQuotaRoutes } from "../../../src/console/quota/account-quota";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import type { ConsoleAccessResolver } from "../../../src/console/auth/access";
import type { AccountQuotaRoutesDeps } from "../../../src/console/quota/account-quota-shared";
import type { XingchiAccessTokenStore } from "../../../src/providers/integrations/xingchi/xingchi-vendor-session-store";

const token = "synthetic-xingchi-session-token";
const access = {
  id: "console-session",
  tenantId: "tenant-a",
  scopes: ["dashboard:read", "dashboard:write"] as const,
  admissionIdentity: "console-user-a",
};

function harness(options: {
  readonly accessResolver?: ConsoleAccessResolver;
  readonly usable?: boolean;
  readonly fetcher?: typeof fetch;
} = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const requestFetcher = options.fetcher ?? Object.assign(async () => Response.json({
    type: "balance", value: 12.5, message: "Balance added", new_balance: 22.5, ignored: "never return this",
  }), { preconnect: fetch.preconnect });
  const fetcher = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push(init === undefined ? { url: String(input) } : { url: String(input), init });
    return requestFetcher(input, init);
  }, { preconnect: fetch.preconnect });
  const vendorSessions: XingchiAccessTokenStore = {
    lookupAccessToken: async (tenantId, id) => options.usable === false ? { status: "expired" } : tenantId !== "tenant-a" || id !== "session-a"
      ? { status: "missing" }
      : { status: "usable", id, access: token },
  };
  const dependencies: AccountQuotaRoutesDeps = {
    accessResolver: options.accessResolver ?? (() => access),
    db: {} as never,
    redis: {} as never,
    providerRegistry: createDefaultProviderRegistry(),
    resolveCredential: async () => "",
    xingchiVendorSessions: vendorSessions,
    xingchiRedeemFetcher: fetcher,
  };
  const app = createAccountQuotaRoutes(dependencies);
  const redeem = (body: unknown, method = "POST") => app.handle(new Request("http://localhost/quota/xingchi-redeem", {
    method,
    headers: { "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  }));
  return { redeem, calls };
}
test("Xingchi redemption is tenant-scoped and requires dashboard write access", async () => {
  const denied = harness({ accessResolver: () => ({ ...access, scopes: ["dashboard:read"] }) });
  expect((await denied.redeem({ vendorSessionId: "session-a", code: "ABC" })).status).toBe(403);
  const foreign = harness({ accessResolver: () => ({ ...access, tenantId: "tenant-b" }) });
  expect((await foreign.redeem({ vendorSessionId: "session-a", code: "ABC" })).status).toBe(404);
  expect(denied.calls).toHaveLength(0);
  expect(foreign.calls).toHaveLength(0);
  const unauthenticated = harness({ accessResolver: () => undefined });
  expect((await unauthenticated.redeem({ vendorSessionId: "session-a", code: "ABC" })).status).toBe(401);
  expect(unauthenticated.calls).toHaveLength(0);
});

test("invalid Xingchi redemption input and unavailable sessions never reach the vendor", async () => {
  const invalid = harness();
  expect((await invalid.redeem({ vendorSessionId: "session-a", code: "   " })).status).toBe(400);
  expect((await invalid.redeem({ vendorSessionId: "session-a", code: "x".repeat(513) })).status).toBe(400);
  expect((await invalid.redeem({ vendorSessionId: " ", code: "ABC" })).status).toBe(400);
  const foreign = harness({ accessResolver: () => ({ ...access, tenantId: "tenant-b" }) });
  expect((await foreign.redeem({ vendorSessionId: "session-a", code: "ABC" })).status).toBe(404);
  const expired = harness({ usable: false });
  expect((await expired.redeem({ vendorSessionId: "session-a", code: "ABC" })).status).toBe(409);
  expect(invalid.calls).toHaveLength(0);
  expect(foreign.calls).toHaveLength(0);
  expect(expired.calls).toHaveLength(0);
});

test("Xingchi redemption sends one authenticated request and returns only the safe result fields", async () => {
  const { redeem, calls } = harness();
  const code = "SYNTHETIC-REDEEM-CODE";
  const response = await redeem({ vendorSessionId: "session-a", code: ` ${code} ` });
  expect(response.status).toBe(200);
  const responseText = await response.text();
  expect(JSON.parse(responseText)).toEqual({
    type: "balance", value: 12.5, message: "Redemption completed.", new_balance: 22.5,
  });
  expect(responseText).not.toContain("Balance added");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe("https://xingchiapi.com/api/v1/redeem");
  expect(calls[0]?.init?.method).toBe("POST");
  expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe(`Bearer ${token}`);
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ code });
  expect(calls[0]?.init?.redirect).toBe("error");
  expect(responseText).not.toContain(code);
  expect(responseText).not.toContain(token);
});

test.each([400, 401, 403, 429, 500, 503])("Xingchi redemption sanitizes vendor HTTP %i errors", async (status) => {
  const vendorSecret = "vendor-secret-error-payload";
  const fetcher = Object.assign(async () => new Response(JSON.stringify({ detail: vendorSecret }), { status }), { preconnect: fetch.preconnect });
  const { redeem, calls } = harness({ fetcher });
  const response = await redeem({ vendorSessionId: "session-a", code: "SYNTHETIC-REDEEM-CODE" });
  expect([400, 409, 429, 502]).toContain(response.status);
  expect(await response.text()).not.toContain(vendorSecret);
  expect(calls).toHaveLength(1);
});
test("Xingchi redemption unwraps the vendor success envelope", async () => {
  const fetcher = Object.assign(async () => Response.json({
    code: 0,
    data: { type: "balance", value: 25, message: "synthetic", new_balance: 125 },
  }), { preconnect: fetch.preconnect });
  const { redeem, calls } = harness({ fetcher });
  const response = await redeem({ vendorSessionId: "session-a", code: "SYNTHETIC-REDEEM-CODE" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    type: "balance", value: 25, message: "Redemption completed.", new_balance: 125,
  });
  expect(calls).toHaveLength(1);
});

test("Xingchi redemption rejects nonzero vendor envelopes without leaking details", async () => {
  const secret = "synthetic-vendor-error-secret";
  const fetcher = Object.assign(async () => Response.json({
    code: 400, data: { type: "balance", value: 25 }, message: secret,
  }), { preconnect: fetch.preconnect });
  const { redeem, calls } = harness({ fetcher });
  const response = await redeem({ vendorSessionId: "session-a", code: "SYNTHETIC-REDEEM-CODE" });
  expect(response.status).toBe(502);
  expect(await response.clone().json()).toEqual({ error: "Redemption failed", code: "redeem_failed" });
  expect(await response.text()).not.toContain(secret);
  expect(calls).toHaveLength(1);
});
test("Xingchi redemption rejects malformed safe-result fields without exposing upstream data", async () => {
  const secret = "SYNTHETIC-REDEEM-CODE";
  const fetcher = Object.assign(async () => Response.json({ type: "unknown", value: Number.NaN, message: secret }), { preconnect: fetch.preconnect });
  const { redeem, calls } = harness({ fetcher });
  const response = await redeem({ vendorSessionId: "session-a", code: secret });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain(secret);
  expect(calls).toHaveLength(1);
});
