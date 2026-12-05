import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useApiKeyAccountOptions } from "./api-keys";
import { queryKeys } from "../query-keys";
import type { ApiKeyAccountOptionsResponse } from "../contracts";
import { jsonResponse } from "../test-helpers";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function captureQuery(keyId: string | undefined, providerIds: readonly string[]) {
  const client = new QueryClient();
  let result: UseQueryResult<ApiKeyAccountOptionsResponse> | undefined;
  function Probe(): null {
    result = useApiKeyAccountOptions(keyId, false, providerIds);
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
  if (!result) throw new Error("account options query was not captured");
  return { client, result };
}

test("account options query keys include canonical provider IDs without mutating the selection", () => {
  const providers = Object.freeze(["xingchi", "openai", "xingchi"]);
  const scoped = queryKeys.apiKeys.accountOptions("saved", providers);
  expect(scoped).toEqual(["console", "api-keys", "account-options", "saved", ["openai", "xingchi"]]);
  expect(scoped).toEqual(queryKeys.apiKeys.accountOptions("saved", ["openai", "xingchi"]));
  expect(scoped).not.toEqual(queryKeys.apiKeys.accountOptions("saved", ["openai"]));
  expect(queryKeys.apiKeys.accountOptions("saved", [])).toEqual(queryKeys.apiKeys.accountOptions("saved"));
  expect(providers).toEqual(["xingchi", "openai", "xingchi"]);
});

test("account options hook serializes sorted deduplicated repeated providerIds alongside encoded keyId", async () => {
  const calls: Array<{ url: string; credentials: RequestCredentials | undefined; signal: AbortSignal | null | undefined }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), credentials: init?.credentials, signal: init?.signal });
    return jsonResponse({ accounts: [], vendorAccounts: [] });
  }) as typeof fetch;
  const { client, result } = captureQuery("saved & key", Object.freeze(["xingchi", "openai", "xingchi"]));
  try {
    await result.refetch({ throwOnError: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/console/api/api-keys/account-options?keyId=saved+%26+key&providerIds=openai&providerIds=xingchi");
    expect(calls[0]?.credentials).toBe("same-origin");
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(client.getQueryCache().getAll().map(query => query.queryKey)).toEqual([
      queryKeys.apiKeys.accountOptions("saved & key", ["openai", "xingchi"]),
    ]);
  } finally { client.clear(); }
});

test("account options hook omits an empty provider filter and keeps provider IDs containing commas literal", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return jsonResponse({ accounts: [], vendorAccounts: [] });
  }) as typeof fetch;
  for (const providers of [[], ["xingchi,openai"]]) {
    const { client, result } = captureQuery(undefined, providers);
    try { await result.refetch({ throwOnError: true }); } finally { client.clear(); }
  }
  expect(urls).toEqual([
    "/console/api/api-keys/account-options",
    "/console/api/api-keys/account-options?providerIds=xingchi%2Copenai",
  ]);
});
