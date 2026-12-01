import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { XingchiBalanceResponse } from "../../lib/hooks/quota";
import { queryKeys } from "../../lib/query-keys";
import { XingchiBalanceCard } from "./XingchiBalanceCard";

function renderWithBalance(balance: XingchiBalanceResponse): string {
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
      createElement(XingchiBalanceCard, { providerId: "xingchi" }),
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
