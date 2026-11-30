import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApiKeyResponse } from "../lib/contracts";

/**
 * `Dialog` renders through a portal and the server renderer refuses portals.
 * Rendering the portal's children inline keeps the markup identical to what
 * the browser paints without a DOM implementation. The stubs mirror the
 * update-modal test's workaround.
 */
const stubHead = { appendChild: () => undefined };
Object.defineProperty(globalThis, "document", {
  value: {
    nodeType: 9,
    body: { nodeType: 1 },
    head: stubHead,
    activeElement: null,
    getElementsByTagName: () => [stubHead],
    createElement: () => ({
      style: {},
      setAttribute: () => undefined,
      appendChild: () => undefined,
    }),
    createTextNode: () => ({}),
  },
  configurable: true,
});

const actualReactDom = await import("react-dom");
mock.module("react-dom", () => ({
  ...actualReactDom,
  createPortal: (node: unknown) => node,
}));

/** Toasts are a no-op seam: the assertions are about rendered copy. */
await import("../lib/toast");
mock.module("../lib/toast", () => ({
  toast: { success: () => undefined, error: () => undefined, dismiss: () => undefined },
}));

// Dynamic on purpose: the portal and toast mocks must register first.
const { ApiKeysPanel, RotateKeyDialog, rotateKeyWarning } = await import("./ApiKeysPanel");
const { queryKeys } = await import("../lib/query-keys");

const ACTIVE_KEY: ApiKeyResponse = {
  id: "key-active-0001",
  keyMode: "personal",
  label: "ci-key",
  scopes: ["routing:invoke"],
  keyPrefix: "ctk_",
  createdAt: "2026-01-02T00:00:00.000Z",
  secretRecoverable: true,
  tokensConsumed: 0,
};

const REVOKED_KEY: ApiKeyResponse = {
  ...ACTIVE_KEY,
  id: "key-revoked-0002",
  label: "old-key",
  revokedAt: "2026-01-05T00:00:00.000Z",
};

const SHARE_TEMPLATE: ApiKeyResponse = {
  ...ACTIVE_KEY,
  id: "key-share-0003",
  keyMode: "share",
  label: "team-share",
  secretRecoverable: false,
};

function renderPanel(keys: readonly ApiKeyResponse[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.apiKeys.all, keys);
  client.setQueryData(queryKeys.network.pools, []);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(ApiKeysPanel)),
  );
}

describe("API key rotation action", () => {
  test("personal keys offer Rotate; a share template does not", () => {
    const markup = renderPanel([ACTIVE_KEY, REVOKED_KEY]);

    // Both personal rows carry the action (the revoked one renders disabled);
    // rotation is a personal-key operation, so the count is exactly two.
    expect(markup.match(/>Rotate</g)?.length).toBe(2);

    expect(renderPanel([SHARE_TEMPLATE])).not.toContain(">Rotate<");
  });

  test("the confirmation explains that clients on the old key fail immediately", () => {
    const markup = renderToStaticMarkup(
      createElement(RotateKeyDialog, {
        target: ACTIVE_KEY,
        onClose: () => undefined,
        onConfirm: async () => undefined,
      }),
    );

    expect(markup).toContain("Rotate API key?");
    expect(markup).toContain("ci-key");
    expect(markup).toContain("Every client still using the old key fails immediately");
    expect(markup).toContain("Rotate key");
    expect(markup).toContain("Cancel");
    // The dialog must not promise that the old key keeps working.
    expect(markup).not.toContain("old key keeps working");
  });

  test("with no target the confirmation dialog stays closed", () => {
    const markup = renderToStaticMarkup(
      createElement(RotateKeyDialog, {
        target: null,
        onClose: () => undefined,
        onConfirm: async () => undefined,
      }),
    );

    expect(markup).toBe("");
  });

  test("the warning names the key, falling back to its id when unlabelled", () => {
    expect(rotateKeyWarning(ACTIVE_KEY)).toContain("ci-key");
    expect(rotateKeyWarning({ ...ACTIVE_KEY, label: "" })).toContain(ACTIVE_KEY.id);
  });
});
