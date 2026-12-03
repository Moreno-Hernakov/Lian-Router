import { describe, expect, test } from "bun:test";
import { mergeXingchiAccounts, sumUniqueXingchiBalance } from "../../../src/providers/integrations/xingchi/xingchi-account-list";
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

const KEY_ROW = {
  id: "acct-key",
  email: null,
  label: "xingchi account",
  status: "active",
  hasCredential: true,
} as const;

describe("xingchi account merge", () => {
  test("API-key-only account appears with unknown balance and api_key_only auth", () => {
    const merged = mergeXingchiAccounts([], [KEY_ROW]);
    expect(merged.available).toBe(true);
    expect(merged.total).toBe(1);
    const row = merged.accounts[0]!;
    expect(row.auth).toBe("api_key_only");
    expect(row.balance).toBeNull();
    expect(row.totalRecharged).toBeNull();
    expect(row.checkin).toBeNull();
    expect(merged.totalBalance).toBe(0);
    expect(merged.healthy).toBe(0);
    expect(merged.unboundSessions).toHaveLength(0);
  });

  test("mixed session + key list keeps both, with the session carrying numbers", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ROW],
      [
        { id: "acct-session", email: "ops@example.com", label: "ops", status: "active", hasCredential: false },
        KEY_ROW,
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

  test("a session nobody claims is reported apart, never as a provider row", () => {
    const merged = mergeXingchiAccounts([SESSION_ROW], []);
    expect(merged.available).toBe(true);
    expect(merged.accounts).toHaveLength(0);
    expect(merged.total).toBe(0);
    expect(merged.unboundSessions).toHaveLength(1);
    expect(merged.unboundSessions[0]!.email).toBe("ops@example.com");
    expect(merged.unboundSessions[0]!.balance).toBe(42.5);
    // The live number still counts toward the card's total.
    expect(merged.totalBalance).toBe(42.5);
    expect(merged.healthy).toBe(1);
  });

  test("zero accounts yields the empty state", () => {
    const merged = mergeXingchiAccounts([], []);
    expect(merged.available).toBe(false);
    expect(merged.total).toBe(0);
    expect(merged.accounts).toHaveLength(0);
    expect(merged.unboundSessions).toHaveLength(0);
  });
});

describe("xingchi session binding", () => {
  test("an explicit account_email binds the session to that row", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ROW],
      [{ id: "acct-1", email: "OPS@Example.com", label: "primary", status: "active", hasCredential: true }],
    );
    expect(merged.accounts).toHaveLength(1);
    expect(merged.accounts[0]!.auth).toBe("session");
    expect(merged.accounts[0]!.balance).toBe(42.5);
    expect(merged.unboundSessions).toHaveLength(0);
  });

  test("a label equal to the session email auto-merges, trimmed and case-insensitive", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ROW],
      [{ id: "acct-1", email: null, label: "  OPS@example.com ", status: "active", hasCredential: true }],
    );
    expect(merged.accounts[0]!.auth).toBe("session");
    expect(merged.accounts[0]!.email).toBe("ops@example.com");
    expect(merged.unboundSessions).toHaveLength(0);
  });

  test("labels are never fuzzy-matched", () => {
    // Four unlabeled keys plus four sessions is exactly the shape the operator
    // reported as eight rows. None of these may pair up on a guess.
    const keys = [
      { id: "k1", email: null, label: "xingchi account", status: "active", hasCredential: true },
      { id: "k2", email: null, label: "xingchi account", status: "active", hasCredential: true },
      { id: "k3", email: null, label: "xingchi account", status: "active", hasCredential: true },
      { id: "k4", email: null, label: "xingchi account", status: "active", hasCredential: true },
    ];
    const sessions = [
      { ...SESSION_ROW, email: "liaan.isforgaming@example.com" },
      { ...SESSION_ROW, email: "projectrexoo@example.com" },
      { ...SESSION_ROW, email: "rexprojectreact@example.com" },
      { ...SESSION_ROW, email: "sutsujinsunarko22@example.com" },
    ];
    const merged = mergeXingchiAccounts(sessions, keys);
    expect(merged.accounts).toHaveLength(4);
    expect(merged.accounts.every((row) => row.auth === "api_key_only")).toBe(true);
    expect(merged.unboundSessions).toHaveLength(4);
    // The canonical row set matches the Accounts card: four accounts.
    expect(merged.total).toBe(4);
  });

  test("a partial label match does not bind", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ROW],
      [{ id: "acct-1", email: null, label: "ops", status: "active", hasCredential: true }],
    );
    expect(merged.accounts[0]!.auth).toBe("api_key_only");
    expect(merged.unboundSessions).toHaveLength(1);
  });

  test("one session binds to one row even when two rows name the same address", () => {
    const merged = mergeXingchiAccounts(
      [SESSION_ROW],
      [
        { id: "a", email: "ops@example.com", label: "a", status: "active", hasCredential: true },
        { id: "b", email: "ops@example.com", label: "b", status: "active", hasCredential: true },
      ],
    );
    expect(merged.accounts.map((row) => row.auth)).toEqual(["session", "session"]);
    // A single session row in the store; the duplicate is a key problem, not a
    // second copy of the vendor account.
    expect(merged.unboundSessions).toHaveLength(0);
    expect(merged.totalBalance).toBe(42.5);
  });

  test("linking by address after the fact moves the session onto the key row", () => {
    const keys = [
      { id: "k1", email: null, label: "xingchi account", status: "active", hasCredential: true },
    ];
    const before = mergeXingchiAccounts([SESSION_ROW], keys);
    expect(before.accounts[0]!.auth).toBe("api_key_only");
    expect(before.unboundSessions).toHaveLength(1);

    const after = mergeXingchiAccounts(
      [SESSION_ROW],
      [{ ...keys[0]!, email: "ops@example.com" }],
    );
    expect(after.accounts[0]!.auth).toBe("session");
    expect(after.accounts[0]!.balance).toBe(42.5);
    expect(after.unboundSessions).toHaveLength(0);
    expect(after.total).toBe(1);
  });
});

describe("xingchi post-hydration balance aggregation", () => {
  test("counts two account rows for one vendor session once", () => {
    const rows = [
      { balance: 7485.53, vendorSessionId: "session-a", providerAccountId: "key-a" },
      { balance: 7485.53, vendorSessionId: "session-a", providerAccountId: "key-b" },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(7485.53);
  });

  test("sums distinct vendor sessions separately", () => {
    const rows = [
      { balance: 100, vendorSessionId: "session-a", email: "same@example.test" },
      { balance: 200, vendorSessionId: "session-b", email: "same@example.test" },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(300);
  });

  test("uses the first row as canonical for repeated identities with different balances", () => {
    const rows = [
      { balance: null, vendorSessionId: "session-a" },
      { balance: 7485.53, vendorSessionId: "session-a" },
      { balance: 20, legacyAccountEmail: "ops@example.test" },
      { balance: 30, legacyAccountEmail: " OPS@example.test " },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(20);
  });

  test("deduplicates normalized tenant-bound legacy account emails", () => {
    const rows = [
      { balance: 7485.53, legacyAccountEmail: " OPS@example.test " },
      { balance: 7485.53, legacyAccountEmail: "ops@example.test" },
      { balance: 7, email: "ops@example.test" },
      { balance: 9, email: "ops@example.test" },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(7485.53 + 7 + 9);
  });

  test("uses provider ids as fallback and does not merge anonymous rows", () => {
    const rows = [
      { balance: 4, providerAccountId: "key-a" },
      { balance: 40, providerAccountId: "key-a" },
      { balance: 5, providerAccountId: "key-b" },
      { balance: 10, providerAccountId: null },
      { balance: 20, providerAccountId: null },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(39);
  });

  test("null balances add zero while normalized tenant-bound emails deduplicate", () => {
    const rows = [
      { balance: 7485.53, legacyAccountEmail: "ops@example.test" },
      { balance: null, legacyAccountEmail: " OPS@example.test " },
      { balance: null, providerAccountId: "unknown-key-a" },
      { balance: 3, providerAccountId: "unknown-key-b" },
    ];
    expect(sumUniqueXingchiBalance(rows)).toBe(7488.53);
  });
});
