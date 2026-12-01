import { afterEach, describe, expect, test } from "bun:test";

import {
  consoleRequest,
  fetchSessionUser,
  setSessionTransitionListener,
  type ApiErrorShape,
} from "./api";
import { jsonResponse } from "./test-helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function installMockFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): void {
  globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

describe("consoleRequest", () => {
  test("uses same-origin credentials for safe reads", async () => {
    const calls: Array<{ input: RequestInfo | URL; init: RequestInit | undefined }> = [];
    installMockFetch(async (input, init) => {
      calls.push({ input, init });
      return jsonResponse({ status: "healthy" });
    });

    await consoleRequest<{ status: string }>("/system/health");

    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.input)).toBe("/console/api/system/health");
    expect(calls[0]?.init?.credentials).toBe("same-origin");
    expect(new Headers(calls[0]?.init?.headers).get("Accept")).toBe("application/json");
  });

  test("echoes the double-submit CSRF cookie before dashboard mutations", async () => {
    const calls: Array<{ input: RequestInfo | URL; init: RequestInit | undefined }> = [];
    installMockFetch(async (input, init) => {
      calls.push({ input, init });
      return jsonResponse({ success: true });
    });
    // Bun has no DOM; stub the cookie jar through a named scope.
    interface CookieJarStub {
      cookie: string;
    }
    // Bun has no DOM, but a sibling suite in the same process may already have
    // installed a non-writable `document`. Assigning to it throws
    // "readonly property", so the stub is installed and removed through
    // `defineProperty`, which is the only write that works in both states.
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: { cookie: "session_token=abc; csrf_token=csrf-cookie" } satisfies CookieJarStub,
    });

    try {
      await consoleRequest<{ success: boolean }>("/api-keys", {
        method: "POST",
        body: JSON.stringify({ label: "test" }),
      });
    } finally {
      if (previousDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        Object.defineProperty(globalThis, "document", previousDocument);
      }
    }

    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.input)).toBe("/console/api/api-keys");
    expect(new Headers(calls[0]?.init?.headers).get("X-CSRF-Token")).toBe("csrf-cookie");
    expect(new Headers(calls[0]?.init?.headers).get("Content-Type")).toBe("application/json");
  });

  test("allows unauthenticated auth mutations to opt out of CSRF exchange", async () => {
    const calls: Array<{ input: RequestInfo | URL; init: RequestInit | undefined }> = [];
    installMockFetch(async (input, init) => {
      calls.push({ input, init });
      return jsonResponse({ status: "success" });
    });

    await consoleRequest<{ status: string }>("/auth/login", {
      method: "POST",
      csrf: false,
      body: JSON.stringify({ email: "admin@example.test", password: "secret" }),
    });

    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.input)).toBe("/console/api/auth/login");
    expect(new Headers(calls[0]?.init?.headers).get("X-CSRF-Token")).toBeNull();
  });
});

describe("fetchSessionUser", () => {
  test("maps an authenticated session to the shared session user shape", async () => {
    installMockFetch(async () =>
      jsonResponse({
        status: "authenticated",
        user_id: "user-1",
        username: "admin",
        email: "admin@example.test",
        display_name: "Admin",
        is_first_boot: false,
        session_expires_at: "2026-09-06T00:00:00.000Z",
        is_platform_admin: true,
      }),
    );

    await expect(fetchSessionUser()).resolves.toEqual({
      id: "user-1",
      username: "admin",
      email: "admin@example.test",
      displayName: "Admin",
      isFirstBoot: false,
      sessionExpiresAt: "2026-09-06T00:00:00.000Z",
      isPlatformAdmin: true,
    });
  });

  test("resolves null when the session is not authenticated", async () => {
    installMockFetch(async () => jsonResponse({ status: "unauthenticated" }));

    await expect(fetchSessionUser()).resolves.toBeNull();
  });
});

describe("vendor auth failures", () => {
  test("a bad vendor password keeps the dialog error and leaves the console session alone", async () => {
    const transitions: string[] = [];
    setSessionTransitionListener((kind) => transitions.push(kind));
    try {
      installMockFetch(async () =>
        jsonResponse({ error: "bad email or password", code: "bad_credentials" }, 400),
      );
      const failure = (await consoleRequest("/quota/xingchi-account-link", {
        method: "POST",
        body: JSON.stringify({ providerAccountId: "acct-1", email: "ops@example.com", password: "nope" }),
      }).catch((error: unknown) => error)) as ApiErrorShape;

      // A 401 here used to read as console-session expiry and bounced the
      // operator to the login screen on a vendor typo.
      expect(transitions).toEqual([]);
      expect(failure.status).toBe(400);
      expect(failure.code).toBe("bad_credentials");
      expect(failure.message).toBe("bad email or password");
    } finally {
      setSessionTransitionListener(undefined);
    }
  });

  test("a needs_login stats answer stays on the page as a row state", async () => {
    const transitions: string[] = [];
    setSessionTransitionListener((kind) => transitions.push(kind));
    try {
      installMockFetch(async () =>
        jsonResponse({ error: "xingchi session expired — re-import the account", code: "needs_login" }, 400),
      );
      const failure = (await consoleRequest(
        "/quota/xingchi-account-stats?email=ops%40example.com",
      ).catch((error: unknown) => error)) as ApiErrorShape;

      expect(transitions).toEqual([]);
      expect(failure.code).toBe("needs_login");
    } finally {
      setSessionTransitionListener(undefined);
    }
  });

  test("a genuine console 401 still expires the session", async () => {
    const transitions: string[] = [];
    setSessionTransitionListener((kind) => transitions.push(kind));
    try {
      installMockFetch(async () => jsonResponse({ error: "Authentication required" }, 401));
      await consoleRequest("/quota/overview").catch(() => undefined);
      expect(transitions).toEqual(["expired"]);
    } finally {
      setSessionTransitionListener(undefined);
    }
  });
});
