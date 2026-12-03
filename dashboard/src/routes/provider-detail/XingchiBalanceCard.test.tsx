import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { XingchiAccountBalance, XingchiBalanceResponse } from "../../lib/hooks/quota";
import type { ProviderAccountResponse } from "../../lib/contracts";
import { queryKeys } from "../../lib/query-keys";
import { XingchiBalanceCard, XingchiSharedKeysDisclosure, sharedVendorKeysLabel } from "./XingchiBalanceCard";

function renderWithBalance(
  balance: XingchiBalanceResponse,
  providerAccounts: readonly ProviderAccountResponse[] = [],
): string {
  const client = new QueryClient();
  // Server render never awaits a query; seed the cache so the first paint the
  // operator sees is the asserted one.
  client.setQueryData(queryKeys.quota.xingchiBalance(), balance);
  client.setQueryData(queryKeys.quota.xingchiAutoClaim(), {
    enabled: false,
    lastRunAt: null,
    nextRunAt: null,
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(XingchiBalanceCard, { providerId: "xingchi", providerAccounts }),
    ),
  );
}

const API_KEY_ONLY: XingchiBalanceResponse = {
  available: true,
  updatedAt: null,
  accounts: [
    {
      email: null,
      label: "xingchi account",
      providerAccountId: "acct-key",
      auth: "api_key_only",
      balance: null,
      frozen: null,
      totalRecharged: null,
      status: "active",
      checkin: null,
      error: null,
    },
  ],
  totalBalance: 0,
  healthy: 0,
  total: 1,
};

const MIXED: XingchiBalanceResponse = {
  ...API_KEY_ONLY,
  accounts: [
    {
      email: "ops@example.com",
      label: "ops",
      providerAccountId: "acct-session",
      vendorSessionId: "vs-ops",
      auth: "session",
      balance: 42.5,
      frozen: 0,
      totalRecharged: 100,
      status: "active",
      checkin: { enabled: true, claimedToday: false, amount: null, nextClaimAt: null },
      error: null,
    },
    API_KEY_ONLY.accounts[0]!,
  ],
  totalBalance: 42.5,
  healthy: 1,
  total: 2,
};

/**
 * The exact shape the operator reported: four API-key rows plus four vendor
 * sessions, which rendered as eight rows against an Accounts card that said
 * "4 total". The card must show four rows and tuck the sessions away.
 */
const FOUR_KEYS_FOUR_SESSIONS: XingchiBalanceResponse = {
  available: true,
  updatedAt: null,
  accounts: Array.from({ length: 4 }, (_, index) => ({
    email: null,
    label: "xingchi account",
    providerAccountId: `acct-key-${index}`,
    auth: "api_key_only" as const,
    balance: null,
    frozen: null,
    totalRecharged: null,
    status: "active",
    checkin: null,
    error: null,
  })),
  unboundSessions: [
    "liaan.isforgaming@example.com",
    "projectrexoo@example.com",
    "rexprojectreact@example.com",
    "sutsujinsunarko22@example.com",
  ].map((email) => ({
    email,
    balance: 12.5,
    frozen: 0,
    totalRecharged: 0,
    status: "active",
    checkin: null,
    error: null,
  })),
  totalBalance: 50,
  healthy: 4,
  total: 4,
};

describe("xingchi balance card", () => {
  test("API-key-only account renders with a session-not-linked badge and no balance", () => {
    const markup = renderWithBalance(API_KEY_ONLY);
    expect(markup).toContain("xingchi account");
    expect(markup).toContain("session not linked");
    expect(markup).not.toContain("No balance snapshot yet");
    // Unknown balance is an em dash, never 0.
    expect(markup).toContain("—");
    // The Stats control is present; check-in is disabled by the session state.
    expect(markup).toContain("Stats");
    expect(markup).toContain("Check-in needs the vendor dashboard session");
  });

  test("mixed list renders both rows and totals only session balances", () => {
    const markup = renderWithBalance(MIXED);
    expect(markup).toContain("ops@example.com");
    expect(markup).toContain("xingchi account");
    expect(markup).toContain("Total balance $42.50");
    expect(markup).toContain("1/2 healthy");
  });

  test("four keys plus four sessions renders four rows and a collapsed subsection", () => {
    const markup = renderWithBalance(FOUR_KEYS_FOUR_SESSIONS);
    // Four provider rows, matching the Accounts card's "4 total".
    expect(markup.match(/session not linked/g) ?? []).toHaveLength(4);
    expect(markup).toContain("4/4 healthy");
    // The unbound sessions are announced but not rendered as rows.
    expect(markup).toContain("Vendor sessions without an API key (4)");
    expect(markup).not.toContain("liaan.isforgaming@example.com");
    // Total counts the live sessions even though they are collapsed.
    expect(markup).toContain("Total balance $50.00");
  });

  test("a dead session reads as 'session expired — re-import', not 'unavailable'", () => {
    const markup = renderWithBalance({
      ...MIXED,
      updatedAt: "2026-12-01T00:00:00.000Z",
      accounts: [
        {
          ...MIXED.accounts[0]!,
          authState: "needs_login",
        },
      ],
      total: 1,
    });
    expect(markup).toContain("session expired — re-import");
    expect(markup).not.toContain("check-in state unavailable");
    // The live read timestamp reaches the footer; it must not say "never".
    expect(markup).not.toContain("Updated never");
  });

  test("an API-key row offers a Link session action", () => {
    const markup = renderWithBalance(API_KEY_ONLY);
    expect(markup).toContain("Link session");
  });

  test("a linked-session row carries the full action set in render order", () => {
    // The reported regression: the row had degraded to Link/Stats/Check-in.
    // Deployed artifact order is Dedicated quota · Redeem · Make primary ·
    // Link session · Stats · Check in.
    const markup = renderWithBalance(MIXED, [
      {
        id: "acct-session",
        providerId: "xingchi",
        tenantId: "tenant-1",
        label: "ops",
        accountEmail: "ops@example.com",
        credentialKind: "api_key",
        status: "active",
        isPrimary: false,
        maxInflight: null,
        vendorSessionId: "vs-ops",
        networkPoolId: null,
        bypassProxy: false,
        usageToday: { inputTokens: 0, outputTokens: 0, requests: 0, costUsd: 0 },
        usageAllTime: { inputTokens: 0, outputTokens: 0, requests: 0, costUsd: 0 },
      } as unknown as ProviderAccountResponse,
    ]);
    const dedicated = markup.indexOf("Dedicated quota");
    const redeem = markup.indexOf(">Redeem<");
    const primary = markup.indexOf("Jadikan utama");
    const stats = markup.indexOf(">Stats<");
    const checkin = markup.indexOf(">Check in<");
    expect(dedicated).toBeGreaterThan(-1);
    expect(redeem).toBeGreaterThan(dedicated);
    expect(primary).toBeGreaterThan(redeem);
    expect(stats).toBeGreaterThan(primary);
    expect(checkin).toBeGreaterThan(stats);
    // The recharged line is part of the balance column, not an action.
    expect(markup).toContain("recharged");
  });

  test("an API-key row keeps the session-not-linked badge and offers Link session", () => {
    const markup = renderWithBalance(API_KEY_ONLY);
    expect(markup).toContain("session not linked");
    expect(markup).toContain("Link session");
    // Dedicated quota needs a live session, so the control is present but inert.
    expect(markup).toContain("Dedicated quota");
  });

  test("zero accounts still shows the account-level empty state", () => {
    const markup = renderWithBalance({
      available: false,
      accounts: [],
      totalBalance: 0,
      healthy: 0,
      total: 0,
    });
    expect(markup).toContain("No xingchi accounts yet");
  });
});

describe("shared vendor keys disclosure", () => {
  const sibling = { ...API_KEY_ONLY.accounts[0]!, vendorSessionId: "session-a", providerAccountId: "acct-child", label: "child key" };
  const groupOfTwo: readonly XingchiAccountBalance[] = [
    { ...MIXED.accounts[0]!, vendorSessionId: "session-a" },
    sibling,
  ];

  test("two keys render a collapsed disclosure with the plural label and no sibling line", () => {
    const markup = renderWithBalance({
      ...MIXED,
      accounts: groupOfTwo,
      totalBalance: 42.5,
      total: 2,
    });
    expect(markup).toContain("2 keys share this vendor account");
    expect(markup).not.toContain("1 keys share this vendor account");
    expect(markup).not.toContain("child key");
    const toggle = markup.match(/<button[^>]*aria-expanded="false"[^>]*>/)?.[0] ?? "";
    expect(toggle).toContain('type="button"');
    expect(toggle).toContain("aria-controls=");
  });

  test("a single key group renders no disclosure control at all", () => {
    const markup = renderWithBalance({ ...MIXED, accounts: [MIXED.accounts[0]!], total: 1 });
    expect(markup).not.toContain("share this vendor account");
    expect(markup).not.toContain("shares this vendor account");
    expect(markup).not.toContain("aria-controls=");
  });

  test("label pluralization is correct for both counts and one sibling collapses", () => {
    expect(sharedVendorKeysLabel(1)).toBe("1 key shares this vendor account");
    expect(sharedVendorKeysLabel(2)).toBe("2 keys share this vendor account");
    expect(sharedVendorKeysLabel(3)).toBe("3 keys share this vendor account");
    const html = renderToStaticMarkup(
      createElement(XingchiSharedKeysDisclosure, { keys: [sibling], onLink: () => {}, open: false, onToggle: () => {}, listId: "shared-keys-1" }),
    );
    expect(html).toContain("2 keys share this vendor account");
    expect(html).not.toContain("child key");
    expect(html).toContain('aria-expanded="false"');
  });

  test("expanding reveals the sibling line, flips aria-expanded, and keeps the Link action wired", () => {
    const linked: XingchiAccountBalance[] = [];
    const html = renderToStaticMarkup(
      createElement(XingchiSharedKeysDisclosure, {
        keys: [sibling],
        onLink: (account) => { linked.push(account); },
        open: true,
        onToggle: () => {},
        listId: "shared-keys-1",
      }),
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("child key");
    expect(html).toContain("no session");
    expect(html).toContain(">Link<");
    const controls = html.match(/aria-controls="([^"]+)"/)?.[1] ?? "";
    expect(controls).not.toBe("");
    expect(html).toContain(`id="${controls}"`);
  });

  test("closing again removes the sibling line while keeping the toggle", () => {
    const html = renderToStaticMarkup(
      createElement(XingchiSharedKeysDisclosure, { keys: [sibling], onLink: () => {}, open: false, onToggle: () => {}, listId: "shared-keys-1" }),
    );
    expect(html).toContain("2 keys share this vendor account");
    expect(html).not.toContain("child key");
    expect(html).toContain('aria-expanded="false"');
  });

  test("clicking the toggle reveals the sibling row and flips aria-expanded", () => {
    // The disclosure is controlled; this mirrors XingchiVendorGroup's own
    // `setKeysOpen((current) => !current)` so the click path is exercised.
    let open = false;
    const toggle = () => { open = !open; };
    const render = () => renderToStaticMarkup(
      createElement(XingchiSharedKeysDisclosure, {
        keys: [sibling], onLink: () => {}, open, onToggle: toggle, listId: "shared-keys-1",
      }),
    );
    const before = render();
    expect(before).toContain('aria-expanded="false"');
    expect(before).not.toContain("child key");

    const tree = XingchiSharedKeysDisclosure({
      keys: [sibling], onLink: () => {}, open, onToggle: toggle, listId: "shared-keys-1",
    }) as { props: { children: readonly { type: unknown; props: Record<string, unknown> }[] } };
    const button = tree.props.children.find((node) => node.type === "button");
    expect(typeof button?.props.onClick).toBe("function");
    (button!.props.onClick as () => void)();

    const after = render();
    expect(after).toContain('aria-expanded="true"');
    expect(after).toContain("child key");
    expect(after).toContain('id="shared-keys-1"');
  });

  test("the Link control inside the expanded list fires onLink with the sibling row", () => {
    const linked: XingchiAccountBalance[] = [];
    const tree = XingchiSharedKeysDisclosure({
      keys: [sibling], onLink: (account) => { linked.push(account); }, open: true, onToggle: () => {}, listId: "shared-keys-1",
    }) as { props: { children: readonly { type: unknown; props: Record<string, unknown> }[] } };
    const list = tree.props.children.find((node) => node.props?.id === "shared-keys-1");
    const row = (list!.props.children as readonly { props: { children: readonly { props: Record<string, unknown> }[] } }[])[0]!;
    const actions = row.props.children[1] as { props: { children: readonly { type: unknown; props: Record<string, unknown> }[] } };
    const linkButton = actions.props.children.find((node) => typeof node.props?.onClick === "function");
    expect(linkButton).toBeDefined();
    (linkButton!.props.onClick as () => void)();
    expect(linked).toHaveLength(1);
    expect(linked[0]!.label).toBe("child key");
  });

  test("no keys renders nothing", () => {
    const html = renderToStaticMarkup(
      createElement(XingchiSharedKeysDisclosure, { keys: [], onLink: () => {}, open: false, onToggle: () => {}, listId: "shared-keys-1" }),
    );
    expect(html).toBe("");
  });
});
