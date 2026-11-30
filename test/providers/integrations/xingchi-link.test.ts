import { describe, expect, test } from "bun:test";
import {
  inspectAccessToken,
  loginAndValidate,
  validateAccessToken,
} from "../../../src/providers/integrations/xingchi/xingchi-link";
import { mergeXingchiAccounts } from "../../../src/providers/integrations/xingchi/xingchi-account-list";

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function tokenWith(claims: Record<string, unknown>): string {
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.${"x".repeat(43)}`;
}

const FUTURE = Math.floor(Date.now() / 1000) + 3600;
const VALID = tokenWith({ email: "ops@example.com", exp: FUTURE, bnd: "bind-1" });

describe("xingchi access token validation", () => {
  test("empty and garbage tokens are rejected", () => {
    expect(inspectAccessToken("").ok).toBe(false);
    const garbage = inspectAccessToken("not-a-token");
    expect(garbage.ok).toBe(false);
    if (garbage.ok) return;
    expect(garbage.code).toBe("invalid_token");
    const short = inspectAccessToken("a.b.c");
    expect(short.ok).toBe(false);
    if (short.ok) return;
    expect(short.code).toBe("invalid_token");
  });

  test("an expired token reports token_expired, not a profile failure", () => {
    const expired = tokenWith({ email: "ops@example.com", exp: Math.floor(Date.now() / 1000) - 60 });
    const check = inspectAccessToken(expired);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe("token_expired");
  });

  test("a well-formed token yields exp, email and bnd", () => {
    const check = inspectAccessToken(VALID);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.token.email).toBe("ops@example.com");
    expect(check.token.bnd).toBe("bind-1");
    expect(check.token.expMs).toBeGreaterThan(Date.now());
  });

  test("a token the vendor refuses is profile_rejected", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ code: "INVALID_TOKEN" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const result = await validateAccessToken(VALID, null, fetcher);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("profile_rejected");
  });
});

describe("xingchi password login", () => {
  test("no browser reports browser_unavailable without launching anything", async () => {
    const result = await loginAndValidate("ops@example.com", "secret", fetch, {
      browserPath: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("browser_unavailable");
  });
});

describe("linked session flips the merged row", () => {
  test("a session in the store links the API-key row and leaves no duplicate", () => {
    const stored = [
      { id: "acct-key", email: "ops@example.com", label: "key", status: "active", hasCredential: true },
    ];
    const before = mergeXingchiAccounts([], stored);
    expect(before.accounts[0]!.auth).toBe("api_key_only");
    expect(before.total).toBe(1);

    // The session arrives from the vendor store; the balance is still null
    // until the live profile read or the snapshot fills it.
    const after = mergeXingchiAccounts([], stored, ["OPS@example.com"]);
    expect(after.accounts[0]!.auth).toBe("session");
    expect(after.accounts[0]!.balance).toBeNull();
    expect(after.accounts).toHaveLength(1);
    expect(after.unboundSessions).toHaveLength(0);
  });

  test("a session with no matching row lands in the unbound list, not as a row", () => {
    const stored = [
      { id: "acct-key", email: null, label: "xingchi account", status: "active", hasCredential: true },
    ];
    const merged = mergeXingchiAccounts([], stored, ["ops@example.com"]);
    expect(merged.accounts).toHaveLength(1);
    expect(merged.accounts[0]!.auth).toBe("api_key_only");
    expect(merged.unboundSessions).toHaveLength(1);
    expect(merged.unboundSessions[0]!.email).toBe("ops@example.com");
  });
});
