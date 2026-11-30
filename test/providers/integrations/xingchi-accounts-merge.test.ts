import { describe, expect, test } from "bun:test";
import { mergeXingchiAccounts } from "../../../src/providers/integrations/xingchi/xingchi-account-list";
import type { XingchiBalanceSnapshotAccount } from "../../../src/providers/integrations/xingchi/xingchi-balance-snapshot";

const SESSION_ROW: XingchiBalanceSnapshotAccount = {
  email: "ops@example.com",
  balance: 42.5,
  frozen: 0,
  totalRecharged: 100,
  status: "active",
  checkin: { enabled: true, claimedToday: false, amount: null, nextClaimAt: null },
  error: null,
};

const SESSION_ENTRY = SESSION_ROW as unknown as XingchiBalanceSnapshotAccount;

describe("xingchi account merge", () => {
  test("API-key-only account appears with unknown balance and api_key_only auth", () => {
    const merged = mergeXingchiAccounts(
      [],
      [
        {
          id: "acct-key",
          email: null,
          label: "xingchi account",
          status: "active",
          hasCredential: true,
        },
      ],
    );
    expect(merged.available).toBe(true);
    expect(merged.total).toBe(1);
    const row = merged.accounts[0]!;
    expect(row.auth).toBe("api_key_only");
    expect(row.balance).toBeNull();
    expect(row.totalRecharged).toBeNull();
    expect(row.checkin).toBeNull();
    expect(merged.totalBalance).toBe(0);
    expect(merged.healthy).toBe(0);
  });

  test("mixed session + key list keeps both, with the session carrying numbers", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ENTRY],
      [
        { id: "acct-session", email: "ops@example.com", label: "ops", status: "active", hasCredential: false },
        { id: "acct-key", email: null, label: "key only", status: "active", hasCredential: true },
        { id: "acct-empty", email: null, label: "empty", status: "error", hasCredential: false },
      ],
    );
    expect(merged.total).toBe(3);
    expect(merged.totalBalance).toBe(42.5);
    expect(merged.healthy).toBe(1);
    expect(merged.accounts.map((row) => row.auth)).toEqual([
      "session",
      "api_key_only",
      "unlinked",
    ]);
    expect(merged.accounts[0]!.providerAccountId).toBe("acct-session");
    expect(merged.accounts[0]!.balance).toBe(42.5);
    expect(merged.accounts[1]!.balance).toBeNull();
    expect(merged.accounts[2]!.status).toBe("error");
  });

  test("snapshot-only rows survive as session rows", () => {
    const merged = mergeXingchiAccounts([SESSION_ENTRY], []);
    expect(merged.available).toBe(true);
    expect(merged.accounts[0]!.providerAccountId).toBeNull();
    expect(merged.accounts[0]!.auth).toBe("session");
  });

  test("zero accounts yields the empty state", () => {
    const merged = mergeXingchiAccounts([], []);
    expect(merged.available).toBe(false);
    expect(merged.total).toBe(0);
    expect(merged.accounts).toHaveLength(0);
  });
});
