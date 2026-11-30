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
