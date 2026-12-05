import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiKeyForm, accountRosterScope, keyCredentialFields, oneTimeSecretForMode } from "./ApiKeyForm";
import { ApiKeyAccountPicker } from "./ApiKeyAccountPicker";
import { queryKeys } from "../lib/query-keys";
import type { ApiKeyAccountOption, ApiKeyResponse } from "../lib/contracts";

const shareRecord: ApiKeyResponse = {
  id: "parent-id", label: "Team share", keyMode: "share", scopes: [], createdAt: "2026-09-01T00:00:00.000Z", secretRecoverable: false, tokensConsumed: 0,
};
function render(mode: "create" | "edit", record: ApiKeyResponse | null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ApiKeyForm, {
        mode,
        record,
        busy: false,
        onDone: () => undefined,
        onClose: () => undefined,
      }),
    ),
  );
}
describe("API key mode form", () => {
  test("personal creation retains custom-key input and one-time secret affordance", () => {
    const markup = render("create", null);
    expect(markup).toContain("Personal");
    expect(markup).toContain("Share template");
    expect(markup).toContain("Custom API key value (optional)");
  });

  test("share template create/edit never renders a raw-key input", () => {
    const createMarkup = render("create", shareRecord);
    const editMarkup = render("edit", shareRecord);
    expect(createMarkup).toContain("does not authenticate requests");
    expect(editMarkup).toContain("does not authenticate requests");
    expect(createMarkup).not.toContain("Custom API key value");
    expect(editMarkup).not.toContain("Custom API key value");
  });
  test("share submission omits a raw bearer value while personal submission can carry one", () => {
    const shareBody = JSON.stringify(keyCredentialFields("share", "never-send-this", "rk_"));
    const personalBody = JSON.stringify(keyCredentialFields("personal", "rk_personal-once", "rk_"));
    expect(shareBody).not.toContain("never-send-this");
    expect(shareBody).toContain('"keyMode":"share"');
    expect(personalBody).toContain('"key":"rk_personal-once"');
  });
  test("only personal creation or conversion exposes an optional one-time secret", () => {
    expect(oneTimeSecretForMode("personal", "rk_once")).toBe("rk_once");
    expect(oneTimeSecretForMode("share", "must-not-show")).toBeNull();
    expect(oneTimeSecretForMode("personal", undefined)).toBeNull();
  });
  test("the proxy selector renders in both personal and share-template modes", () => {
    const personal = render("create", null);
    const share = render("create", shareRecord);
    for (const markup of [personal, share]) {
      expect(markup).toContain("Proxy");
      expect(markup).toContain("Default (provider routing)");
    }
    // A share template's pool is inherited by the children it mints, so the
    // copy has to say so rather than describe a single key's traffic.
    expect(share).toContain("every child key minted from it");
  });
  test("a key with no pools offers an explanation instead of an empty picker", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // A resolved empty pool list is the state that used to render a dropdown
    // whose only entry was the default.
    client.setQueryData(queryKeys.network.pools, []);
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ApiKeyForm, {
          mode: "create",
          record: null,
          busy: false,
          onDone: () => undefined,
          onClose: () => undefined,
        }),
      ),
    );
    // The explanation replaces an empty dropdown, and the field still reads as
    // "Default (provider routing)" rather than blank.
    expect(markup).toContain("No active proxy pool exists in this tenant");
    expect(markup).toContain("Default (provider routing)");
  });
  test("edit keeps exact token budgets and an intentionally empty scope set", () => {
    const markup = render("edit", { ...shareRecord, dailyTokenLimit: 1_234_567, monthlyTokenLimit: 12_345_678 });
    expect(markup).toContain('value="1234567"');
    expect(markup).toContain('value="12345678"');
    expect(markup).not.toContain('type="checkbox" checked=""');
  });
  test("share editing explains existing children and exposes account policy alongside models", () => {
    const markup = render("edit", shareRecord);
    expect(markup).toContain("future children only");
    expect(markup).toContain("Existing children keep their original policy");
    expect(markup).toContain("Model and account access");
    expect(markup).toContain("All authorized accounts");
  });
  test("personal edits do not expose or validate hidden account policy controls", () => {
    const markup = render("edit", { ...shareRecord, keyMode: "personal", providerAccountAllowlist: ["stale-key"], primaryVendorSessionId: "missing-session" });
    expect(markup).not.toContain("Select account");
    expect(markup).not.toContain("Refresh metadata");
    expect(markup).not.toContain("Only selected accounts and keys");
  });
  test("edit renders both conflicting keys and the saved per-template primary without clearing them", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rows: ApiKeyAccountOption[] = ["first", "second"].map(id => ({
      id, providerId: "xingchi", label: id, tenantId: "tenant", vendorSessionId: "session", vendorSessionLabel: "Owner account",
      vendorKeyId: id, vendorGroupId: "gpt", vendorGroupName: "GPT", modelIds: [], status: "active",
      cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null,
    }));
    client.setQueryData(queryKeys.apiKeys.accountOptions(shareRecord.id), { accounts: rows, vendorAccounts: [{ id: "session", label: "Owner account", status: "connected" }] });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ApiKeyForm, {
      mode: "edit", record: { ...shareRecord, providerAccountAllowlist: ["first", "second"], primaryVendorSessionId: "session" },
      busy: false, onDone: () => undefined, onClose: () => undefined,
    })));
    expect(markup.match(/aria-invalid="true"/g)).toHaveLength(2);
    expect(markup).toContain("Primary for this key");
    expect(markup).toContain("Select only one key per vendor group");
    expect(markup).toContain("The saved policy is retained for unrelated edits");
    expect(markup).toContain("Primary: Owner account");
  });
  test("saved vendor accounts without keys remain visible with sign-in status and no invented leaf", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.apiKeys.accountOptions(shareRecord.id), { accounts: [], vendorAccounts: [{ id: "empty", label: "Empty vendor", status: "needs_login" }] });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ApiKeyForm, {
      mode: "edit", record: shareRecord, busy: false, onDone: () => undefined, onClose: () => undefined,
    })));
    expect(markup).toContain("Empty vendor");
    expect(markup).toContain("Sign-in required");
    expect(markup).toContain("No saved API keys for this vendor account");
    expect(markup).not.toContain('aria-label="Select key');
  });
  test("provider selection uses a dropdown and retains every saved provider", () => {
    const markup = render("edit", { ...shareRecord, providerAllowlist: ["xingchi", "openai"] });
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('aria-label="Provider allowlist"');
    expect(markup).toContain('aria-label="Remove provider xingchi"');
    expect(markup).toContain('aria-label="Remove provider openai"');
    expect(markup).not.toContain("comma-separated");
    const createMarkup = render("create", null);
    expect(createMarkup).toContain('aria-label="Provider allowlist"');
    expect(createMarkup).toContain("All providers allowed");
  });
  test("Xingchi provider scope excludes other providers even when selected", () => {
    const accounts: ApiKeyAccountOption[] = ["xingchi", "openai"].map(providerId => ({
      id: `${providerId}-key`, providerId, label: `${providerId} credential`, tenantId: "tenant",
      vendorSessionId: providerId === "xingchi" ? "session" : null, vendorSessionLabel: null,
      vendorKeyId: "key", vendorGroupId: "gpt", vendorGroupName: "GPT", modelIds: [], status: "active",
      cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null,
    }));
    const markup = renderToStaticMarkup(createElement(ApiKeyAccountPicker, {
      accounts, vendorAccounts: [{ id: "session", label: "Xingchi owner", status: "connected" }], providerIds: ["xingchi"],
      selected: ["openai-key"], primary: null, restricted: true, busy: false, errors: {}, refreshingSession: null,
      onSelect: () => undefined, onPrimary: () => undefined, onRefresh: () => undefined, onIncompleteChange: () => undefined,
    }));
    expect(markup).toContain("xingchi credential");
    expect(markup).toContain("Xingchi owner");
    expect(markup).not.toContain("openai credential");
    for (const providerIds of [[], ["xingchi", "openai"]]) {
      const allMarkup = renderToStaticMarkup(createElement(ApiKeyAccountPicker, {
        accounts, vendorAccounts: [{ id: "session", label: "Xingchi owner", status: "connected" }], providerIds,
        selected: [], primary: null, restricted: true, busy: false, errors: {}, refreshingSession: null,
        onSelect: () => undefined, onPrimary: () => undefined, onRefresh: () => undefined, onIncompleteChange: () => undefined,
      }));
      expect(allMarkup).toContain("xingchi credential");
      expect(allMarkup).toContain("openai credential");
    }
  });
  test("non-Xingchi provider scope excludes Xingchi vendor sessions", () => {
    const markup = renderToStaticMarkup(createElement(ApiKeyAccountPicker, {
      accounts: [], vendorAccounts: [{ id: "session", label: "Xingchi owner", status: "connected" }], providerIds: ["openai"],
      selected: [], primary: null, restricted: true, busy: false, errors: {}, refreshingSession: null,
      onSelect: () => undefined, onPrimary: () => undefined, onRefresh: () => undefined, onIncompleteChange: () => undefined,
    }));
    expect(markup).not.toContain("Xingchi owner");
  });
  test("scoped saved selections offer anonymous explicit removal without changing on render", () => {
    const selected = ["hidden-saved-id"];
    const changes: string[][] = [];
    const props = {
      accounts: [{
        id: "hidden-saved-id", providerId: "unknown", label: "Private saved label", tenantId: null,
        vendorSessionId: null, vendorSessionLabel: null, vendorKeyId: null, vendorGroupId: null,
        vendorGroupName: null, modelIds: [], status: "deleted", cooldownUntil: null,
        isPrimary: false, selectable: false, disabledReason: "account_deleted",
      }] satisfies ApiKeyAccountOption[],
      vendorAccounts: [], selected, primary: null, restricted: true, busy: false, errors: {}, refreshingSession: null,
      onSelect: (ids: string[]) => { changes.push(ids); }, onPrimary: () => undefined, onRefresh: () => undefined, onIncompleteChange: () => undefined,
    };
    const scoped = renderToStaticMarkup(createElement(ApiKeyAccountPicker, { ...props, providerIds: ["xingchi"] }));
    expect(scoped).toContain("1 saved selection is outside the current provider scope or unavailable");
    expect(scoped).toContain("Remove hidden selections");
    expect(scoped).not.toContain("Private saved label");
    expect(scoped).not.toContain("hidden-saved-id");
    expect(changes).toEqual([]);
    expect(selected).toEqual(["hidden-saved-id"]);
    const unrestricted = renderToStaticMarkup(createElement(ApiKeyAccountPicker, { ...props, providerIds: [] }));
    expect(unrestricted).not.toContain("Remove hidden selections");
    expect(unrestricted).toContain("Private saved label");
    expect(changes).toEqual([]);
  });
  test("sole Xingchi qualified model scopes accounts while persisted providers stay unrestricted", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.providers.flatAll, [{ qualified: "xingchi/gpt-6.1-sol", providerId: "xingchi", providerLabel: "Xingchi", modelId: "gpt-6.1-sol", kind: "model", entry: { contextLimit: null, outputLimit: null, wireFamily: "chat" } }]);
    client.setQueryData(queryKeys.apiKeys.accountOptions(shareRecord.id), { accounts: [{
      id: "cb-key", providerId: "cb", label: "Other provider private label", tenantId: "tenant", vendorSessionId: null,
      vendorSessionLabel: null, vendorKeyId: null, vendorGroupId: null, vendorGroupName: null, modelIds: [], status: "active",
      cooldownUntil: null, isPrimary: false, selectable: true, disabledReason: null,
    }], vendorAccounts: [] });
    client.setQueryData(queryKeys.apiKeys.accountOptions(shareRecord.id, ["xingchi"]), { accounts: [], vendorAccounts: [{ id: "xc-owner", label: "Xingchi fixture owner", status: "connected" }] });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ApiKeyForm, {
      mode: "edit", record: { ...shareRecord, modelAllowlist: ["xingchi/gpt-6.1-sol"], providerAllowlist: [], providerAccountAllowlist: [] },
      busy: false, onDone: () => undefined, onClose: () => undefined,
    })));
    expect(markup).toContain("Xingchi fixture owner");
    expect(markup).not.toContain("Other provider private label");
    expect(markup).toContain("All providers allowed");
  });
  test("catalog identities scope multiple providers and fail closed on conflicts and ambiguous routing names", () => {
    const catalog = [
      { qualified: "xingchi/gpt-6.1-sol", providerId: "xingchi", kind: "model" as const },
      { qualified: "custom/path/with/slashes", providerId: "openai", kind: "model" as const },
      { qualified: "xingchi/alias", providerId: "", kind: "alias" as const },
      { qualified: "combo/name", providerId: "", kind: "combo" as const },
      { qualified: "ambiguous", providerId: "xingchi", kind: "model" as const },
      { qualified: "ambiguous", providerId: "openai", kind: "model" as const },
    ];
    expect(accountRosterScope([], ["xingchi/gpt-6.1-sol", "custom/path/with/slashes"], catalog)).toEqual({ providerIds: ["xingchi", "openai"], blocked: false });
    expect(accountRosterScope(["cb"], ["xingchi/gpt-6.1-sol"], catalog)).toEqual({ providerIds: [], blocked: true });
    for (const model of ["xingchi/alias", "combo/name", "xingchi/unknown", "ambiguous"]) {
      expect(accountRosterScope([], [model], catalog).blocked).toBe(true);
      expect(accountRosterScope(["openai"], [model], catalog)).toEqual({ providerIds: ["openai"], blocked: false });
    }
    expect(accountRosterScope([], [], catalog)).toEqual({ providerIds: [], blocked: false });
    expect(accountRosterScope(["xingchi"], [], catalog)).toEqual({ providerIds: ["xingchi"], blocked: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.providers.flatAll, [{ ...catalog[0], entry: { contextLimit: null, outputLimit: null, wireFamily: "chat" } }]);
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ApiKeyForm, {
      mode: "edit", record: { ...shareRecord, modelAllowlist: ["xingchi/gpt-6.1-sol"], providerAllowlist: ["cb"] },
      busy: false, onDone: () => undefined, onClose: () => undefined,
    })));
    expect(markup).toContain("Accounts are not loaded:");
    expect(markup).not.toContain("Retry account list");
    expect(markup).not.toContain("Loading authorized accounts");
  });
});
