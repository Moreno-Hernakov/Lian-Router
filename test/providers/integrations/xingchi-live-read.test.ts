import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeXingchiAccounts } from "../../../src/providers/integrations/xingchi/xingchi-account-list";
import {
  readXingchiBalanceSnapshot,
  recordXingchiLiveRead,
} from "../../../src/providers/integrations/xingchi/xingchi-balance-snapshot";
import {
  createXingchiLiveHydrator,
  type XingchiLiveReads,
  type XingchiSessionToken,
} from "../../../src/providers/integrations/xingchi/xingchi-live-read";
import type { XingchiCheckinState } from "../../../src/providers/integrations/xingchi/xingchi-session";

const NOW_MS = Date.parse("2026-12-01T00:00:00.000Z");

/**
 * The provider row the link route leaves behind: `account_email` bound to the
 * pasted session's address, and the session store holding the access token
 * with an empty refresh token. No snapshot file exists in this shape — that is
 * the whole point of the regression.
 */
const LINKED_ROW = {
  id: "acct-session",
  email: "ops@example.com",
  label: "primary",
  status: "active",
  hasCredential: true,
} as const;

function tokensFor(expiresAt: string | null): ReadonlyMap<string, XingchiSessionToken> {
  return new Map([
    ["ops@example.com", { access: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvcHMifQ.c2ln", refresh: "", expiresAt }],
  ]);
}

function stubVendor(checkin: XingchiCheckinState | null): {
  reads: XingchiLiveReads;
  calls: { profile: number; checkin: number };
} {
  const calls = { profile: 0, checkin: 0 };
  return {
    calls,
    reads: {
      profile: async () => {
        calls.profile += 1;
        return { balance: 12.5, frozen_balance: 0, total_recharged: 40, status: "active" };
      },
      checkin: async () => {
        calls.checkin += 1;
        return checkin;
      },
    },
  };
}

const ENABLED = {
  enabled: true,
  claimedToday: false,
  amount: null,
  nextClaimAt: "2026-12-01T16:00:00.000Z",
};

describe("xingchi live read (access-token link, no snapshot)", () => {
  const created: string[] = [];

  afterEach(async () => {
    delete process.env["XINGCHI_BALANCE_FILE"];
    await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  test("check-in comes from the vendor when only an access token was linked", async () => {
    // Before the fix: merge input has no snapshot row, so checkin and balance
    // are both null and the card says "check-in state unavailable".
    const merged = mergeXingchiAccounts([], [LINKED_ROW], ["ops@example.com"]);
    expect(merged.accounts[0]!.checkin).toBeNull();
    expect(merged.accounts[0]!.balance).toBeNull();

    const vendor = stubVendor(ENABLED);
    const hydrator = createXingchiLiveHydrator(vendor.reads, () => NOW_MS);
    const { rows, readAt } = await hydrator.hydrate(merged.accounts, tokensFor("2026-12-01T12:00:00.000Z"));

    const row = rows[0]!;
    expect(row.checkin).not.toBeNull();
    expect(row.checkin!.enabled).toBe(true);
    expect(row.checkin!.claimedToday).toBe(false);
    expect(row.checkin!.nextClaimAt).toBe(ENABLED.nextClaimAt);
    expect(row.balance).toBe(12.5);
    expect(row.authState).toBe("ok");
    // The route maps this to `updatedAt`; it must never be "never" after a read.
    expect(readAt).toBe("2026-12-01T00:00:00.000Z");
    expect(vendor.calls).toEqual({ profile: 1, checkin: 1 });
  });

  test("expired access token with no refresh token is needs_login, with no vendor call", async () => {
    const merged = mergeXingchiAccounts([], [LINKED_ROW], ["ops@example.com"]);
    const vendor = stubVendor(ENABLED);
    const hydrator = createXingchiLiveHydrator(vendor.reads, () => NOW_MS);
    const { rows } = await hydrator.hydrate(merged.accounts, tokensFor("2026-11-30T00:00:00.000Z"));

    expect(rows[0]!.authState).toBe("needs_login");
    expect(rows[0]!.checkin).toBeNull();
    expect(vendor.calls).toEqual({ profile: 0, checkin: 0 });
  });

  test("a vendor-disabled check-in is a state, not an unavailable one", async () => {
    const merged = mergeXingchiAccounts([], [LINKED_ROW], ["ops@example.com"]);
    const vendor = stubVendor({ enabled: false, claimedToday: false, amount: null, nextClaimAt: null });
    const hydrator = createXingchiLiveHydrator(vendor.reads, () => NOW_MS);
    const { rows } = await hydrator.hydrate(merged.accounts, tokensFor("2026-12-01T12:00:00.000Z"));

    expect(rows[0]!.checkin).not.toBeNull();
    expect(rows[0]!.checkin!.enabled).toBe(false);
  });

  test("the live read is written back so the timer and the card agree on updatedAt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xingchi-live-"));
    created.push(dir);
    const file = join(dir, "xingchi-balance.json");
    process.env["XINGCHI_BALANCE_FILE"] = file;
    expect(await readXingchiBalanceSnapshot()).toBeNull();

    const merged = mergeXingchiAccounts([], [LINKED_ROW], ["ops@example.com"]);
    const vendor = stubVendor(ENABLED);
    const hydrator = createXingchiLiveHydrator(vendor.reads, () => NOW_MS);
    const { readAt } = await hydrator.hydrate(merged.accounts, tokensFor("2026-12-01T12:00:00.000Z"));
    expect(readAt).not.toBeNull();
    expect(await recordXingchiLiveRead(hydrator.patches(), readAt!)).toBe(true);

    const written = JSON.parse(await readFile(file, "utf8")) as {
      updatedAt: string;
      accounts: { email: string; checkin: { enabled: boolean } | null }[];
    };
    expect(written.updatedAt).toBe(readAt!);
    expect(written.accounts[0]!.email).toBe("ops@example.com");
    expect(written.accounts[0]!.checkin!.enabled).toBe(true);
    expect((await readXingchiBalanceSnapshot())?.updatedAt).toBe(readAt!);
  });
});
