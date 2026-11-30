/**
 * Merges the vendor-session snapshot with the tenant's xingchi provider rows.
 *
 * The two sources answer different questions. `provider_accounts` is the truth
 * about what an operator added — an API key, a mirror of an OAuth account — so
 * it decides which rows exist. The snapshot is the truth about live numbers,
 * and only a dashboard session produces them. An account that carries an
 * `sk-` key and no session therefore renders as a row with unknown balance and
 * `auth: "api_key_only"`; it must never borrow a zero.
 */
import type { XingchiBalanceSnapshotAccount } from "./xingchi-balance-snapshot";

export type XingchiAccountAuth = "session" | "api_key_only" | "unlinked";

/** The provider-account fields this merge needs; kept narrow for tests. */
export interface XingchiStoredAccount {
  readonly id: string;
  readonly email: string | null;
  readonly label: string | null;
  readonly status: string | null;
  readonly hasCredential: boolean;
}

/** One row as the console serves it (snapshot fields plus identity/auth). */
export interface XingchiBalanceAccount {
  readonly email: string | null;
  readonly label: string | null;
  readonly providerAccountId: string | null;
  readonly auth: XingchiAccountAuth;
  readonly balance: number | null;
  readonly frozen: number | null;
  readonly totalRecharged: number | null;
  readonly status: string | null;
  readonly checkin: XingchiBalanceSnapshotAccount["checkin"];
  readonly error: string | null;
}

export interface XingchiBalanceMerge {
  readonly available: boolean;
  readonly accounts: readonly XingchiBalanceAccount[];
  readonly totalBalance: number;
  readonly healthy: number;
  readonly total: number;
}

export function mergeXingchiAccounts(
  snapshotAccounts: readonly XingchiBalanceSnapshotAccount[],
  stored: readonly XingchiStoredAccount[],
): XingchiBalanceMerge {
  const byEmail = new Map(
    snapshotAccounts
      .filter((account) => account.email.length > 0)
      .map((account) => [account.email.toLowerCase(), account]),
  );
  const seen = new Set<string>();
  const accounts: XingchiBalanceAccount[] = stored.map((row) => {
    const key = (row.email ?? "").toLowerCase();
    const snap = key.length > 0 ? byEmail.get(key) : undefined;
    if (snap !== undefined) seen.add(key);
    return {
      email: snap?.email ?? row.email,
      label: row.label,
      providerAccountId: row.id,
      auth:
        snap !== undefined ? "session" : row.hasCredential ? "api_key_only" : "unlinked",
      balance: snap?.balance ?? null,
      frozen: snap?.frozen ?? null,
      totalRecharged: snap?.totalRecharged ?? null,
      status: snap?.status ?? row.status,
      checkin: snap?.checkin ?? null,
      error: snap?.error ?? null,
    };
  });
  // Snapshot-only rows are pre-mirror session imports; they still carry live
  // numbers, and dropping them would hide balances the operator can see.
  for (const snap of snapshotAccounts) {
    if (seen.has(snap.email.toLowerCase())) continue;
    accounts.push({
      email: snap.email,
      label: null,
      providerAccountId: null,
      auth: "session",
      balance: snap.balance ?? null,
      frozen: snap.frozen ?? null,
      totalRecharged: snap.totalRecharged ?? null,
      status: snap.status ?? null,
      checkin: snap.checkin,
      error: snap.error,
    });
  }
  const sessions = accounts.filter((account) => account.auth === "session");
  return {
    available: accounts.length > 0,
    accounts,
    totalBalance: sessions.reduce((sum, account) => sum + (account.balance ?? 0), 0),
    healthy: sessions.filter((account) => account.error === null).length,
    total: accounts.length,
  };
}
