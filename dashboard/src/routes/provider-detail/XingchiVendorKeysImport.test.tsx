import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createXingchiSessionGuard } from "./xingchi-reconnect";
import { xingchiSessionError } from "./xingchi-session-errors";
import { jsonResponse } from "../../lib/test-helpers";
import type { XingchiVendorKeyCandidate } from "../../lib/hooks/xingchi-key-creation";
import { useImportXingchiVendorKeys, useXingchiVendorKeys } from "../../lib/hooks/xingchi-key-creation";
import { selectedXingchiImportKeyIds, XingchiImportKeyRows } from "./XingchiImportKeysDialog";

function renderWithClient(element: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
}


describe("selected vendor-key import", () => {
  test("defaults to no selected keys and submits only explicitly selected importable ids", () => {
    const candidates: readonly XingchiVendorKeyCandidate[] = [
      { id: "candidate-a", name: "Alpha", importable: true },
      { id: "candidate-b", name: "Unavailable", importable: false },
      { id: "candidate-c", name: "Gamma", importable: true },
    ];
    expect(selectedXingchiImportKeyIds(candidates, new Set())).toEqual([]);
    expect(selectedXingchiImportKeyIds(candidates, new Set(["candidate-c", "candidate-b", "foreign-id"]))).toEqual(["candidate-c"]);
    expect(selectedXingchiImportKeyIds(candidates.slice(0, 1), new Set(["candidate-c"]))).toEqual([]);
    expect(selectedXingchiImportKeyIds([...candidates, candidates[0]!], new Set(["candidate-a"]))).toEqual(["candidate-a"]);
  });

  test("preview loads metadata only for its exact session and import POST sends subset keyIds", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(input).includes("/keys")) return jsonResponse({ keys: [{ id: "only-this-id", name: "Safe name", importable: true }] });
      return jsonResponse({ imported: 1, duplicates: 0, unavailable: 0, failed: 0, results: [{ name: "Safe name", status: "imported" }] });
    }) as typeof fetch;

    try {
      let refetch: (() => Promise<unknown>) | undefined;
      let mutate: ((variables: unknown) => Promise<unknown>) | undefined;
      function Capture(): null {
        refetch = useXingchiVendorKeys("session-exact").refetch as unknown as () => Promise<unknown>;
        mutate = useImportXingchiVendorKeys().mutateAsync as unknown as (variables: unknown) => Promise<unknown>;
        return null;
      }
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Capture)));
      if (!refetch || !mutate) throw new Error("Xingchi import hooks were not captured");
      await refetch();
      await mutate({ sessionId: "session-exact", keyIds: ["only-this-id"] });
      expect(requests).toHaveLength(2);
      expect(requests[0]!.url).toContain("/quota/xingchi-vendor-sessions/session-exact/keys");
      expect(requests[0]!.method).toBe("GET");
      expect(requests[1]!.url).toContain("/quota/xingchi-vendor-sessions/session-exact/import-keys");
      expect(requests[1]!.method).toBe("POST");
      expect(requests[1]!.body).toEqual({ keyIds: ["only-this-id"] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("shared guard rejects other session operations until selection is released", () => {
    const guard = createXingchiSessionGuard();
    expect(guard.acquire()).toBe(true);
    expect(guard.acquire()).toBe(false);
    guard.release();
    expect(guard.acquire()).toBe(true);
  });

  test("metadata queries are session-scoped and a failed import remains rejected with safe view", async () => {
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return jsonResponse({ code: "invalid_key_selection", message: "DO_NOT_RENDER_VENDOR_BODY" }, 400);
    }) as typeof fetch;
    try {
      let importKeys: ((variables: { sessionId: string; keyIds: readonly string[] }) => Promise<unknown>) | undefined;
      function Capture(): null {
        useXingchiVendorKeys(null);
        importKeys = useImportXingchiVendorKeys().mutateAsync;
        return null;
      }
      renderWithClient(createElement(Capture));
      expect(requests).toEqual([]);
      if (!importKeys) throw new Error("Import hook missing");
      await expect(importKeys({ sessionId: "other-session", keyIds: ["selected-only"] })).rejects.toMatchObject({ code: "invalid_key_selection" });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain("/other-session/import-keys");
      const view = xingchiSessionError("import", { status: 400, code: "invalid_key_selection", message: "DO_NOT_RENDER_VENDOR_BODY" });
      expect(view.text).not.toContain("DO_NOT_RENDER");
      expect(view.suggestReconnect).toBe(false);
      expect(view.retryable).toBe(true);
    } finally { globalThis.fetch = originalFetch; }
  });

  test("empty or duplicate selection never sends an import POST", async () => {
    const originalFetch = globalThis.fetch;
    let posted = 0;
    globalThis.fetch = Object.assign(async () => { posted++; return jsonResponse({}); }, { preconnect: originalFetch.preconnect });
    try {
      let importKeys: ((variables: { sessionId: string; keyIds: readonly string[] }) => Promise<unknown>) | undefined;
      function Capture(): null {
        importKeys = useImportXingchiVendorKeys().mutateAsync;
        return null;
      }
      renderWithClient(createElement(Capture));
      if (!importKeys) throw new Error("Import hook missing");
      for (const keyIds of [[], ["same", "same"]]) {
        await expect(importKeys({ sessionId: "exact-session", keyIds })).rejects.toMatchObject({ code: "invalid_request" });
      }
      expect(posted).toBe(0);
    } finally { globalThis.fetch = originalFetch; }
  });
});

describe("vendor group display in the import dialog", () => {
  const grouped: readonly XingchiVendorKeyCandidate[] = [
    { id: "a", name: "Alpha", importable: true, groupId: "3", groupName: "openAI" },
    { id: "b", name: "Beta", importable: true, groupId: null, groupName: "claude" },
    { id: "c", name: "Gamma", importable: false, groupId: null, groupName: null },
  ];

  test("group chip renders next to the key name only when groupName is present", () => {
    const html = renderToStaticMarkup(createElement(XingchiImportKeyRows, {
      keys: grouped,
      selected: new Set<string>(),
      busy: false,
      isFetching: false,
      onToggle: () => {},
    }));
    expect(html).toContain("openAI");
    expect(html).toContain("claude");
    expect(html).toContain("Available to import");
    expect(html).toContain("Unavailable from vendor; cannot be selected");
    // section heading + chip + aria-label for the single openAI row
    expect(html.match(/openAI/g)).toHaveLength(3);
    expect(html).not.toContain("group null");
  });

  test("no group markup is emitted when every candidate has a null group", () => {
    const html = renderToStaticMarkup(createElement(XingchiImportKeyRows, {
      keys: [{ id: "a", name: "Alpha", importable: true, groupId: null, groupName: null }],
      selected: new Set<string>(),
      busy: false,
      isFetching: false,
      onToggle: () => {},
    }));
    expect(html).toContain("Alpha");
    expect(html).not.toContain("(group");
    expect(html.match(/border-radius:9999px/g) ?? []).toHaveLength(0);
  });

  test("checkbox aria-label carries the group and selection stays id-only", () => {
    const html = renderToStaticMarkup(createElement(XingchiImportKeyRows, {
      keys: grouped,
      selected: new Set(["a"]),
      busy: false,
      isFetching: false,
      onToggle: () => {},
    }));
    expect(html).toContain('aria-label="Select Alpha (group openAI)"');
    expect(html).toContain('aria-label="Gamma unavailable"');
    expect(selectedXingchiImportKeyIds(grouped, new Set(["a", "b", "c"]))).toEqual(["a", "b"]);
  });
});
