/**
 * Live reads for the xingchi balance rows.
 *
 * The snapshot file is written by a host timer that starts with
 * `refreshAllAccounts()`, so an account linked by pasting an **access token**
 * (no refresh token) never gets a row: the timer cannot rotate it, records
 * `checkin: null`, and the card renders "check-in state unavailable" forever.
 * A pasted access token is still a valid dashboard session for a day, and
 * `/api/v1/user/*` answers it until it expires — so the console route reads
 * profile and check-in live with that token instead of waiting for a timer
 * that will never fill them in.
 *
 * Budgets, by design:
 *   - at most one `/user/profile` and one `/user/checkin` per linked address
 *     per pass, whatever the number of rows naming it;
 *   - a read only fires when the corresponding value is missing, unless the
 *     caller asks for a forced re-read (the operator pressing Refresh);
 *   - an access token known to be expired with no refresh token is
 *     `needs_login`, decided locally — no vendor round trip is spent on a
 *     credential that cannot answer.
 */
import type { XingchiAuthState } from "./xingchi-account-list";
import type { XingchiCheckinState } from "./xingchi-session";

/** One stored vendor session, narrowed to what a live read needs. */
export interface XingchiSessionToken {
  readonly access: string;
  readonly refresh: string;
  /** ISO instant from the access token's `exp` claim; null when unreadable. */
  readonly expiresAt: string | null;
}

/** The row fields a live read can fill. Kept structural so both row kinds fit. */
export interface XingchiLiveHydratable {
  readonly email: string | null;
  readonly balance: number | null;
  readonly frozen: number | null;
  readonly totalRecharged: number | null;
  readonly status: string | null;
  readonly checkin: XingchiCheckinState | null;
  readonly authState?: XingchiAuthState;
}

/** Vendor reads, injected so tests can stub the network away. */
export interface XingchiLiveReads {
  readonly profile: (access: string) => Promise<Record<string, unknown> | null>;
  readonly checkin: (access: string) => Promise<XingchiCheckinState | null>;
}

/** What a live pass learned about one address, for the snapshot write-back. */
export interface XingchiLivePatch {
  readonly email: string;
  readonly balance?: number;
  readonly frozen?: number;
  readonly totalRecharged?: number;
  readonly status?: string;
  readonly checkin?: XingchiCheckinState;
}

/** The patch while it is being filled; the exported view is read-only. */
interface MutableLivePatch {
  email: string;
  balance?: number;
  frozen?: number;
  totalRecharged?: number;
  status?: string;
  checkin?: XingchiCheckinState;
}

export interface XingchiLiveHydrateOptions {
  /**
   * Re-read even the values a row already carries.
   *
   * `?live=1` on the balance route is the operator pressing Refresh: the
   * snapshot is a cache with its own cadence, and honouring it on that pass
   * would re-serve the stale number the button exists to replace.
   */
  readonly force?: boolean;
}

export interface XingchiLiveHydrator {
  hydrate<T extends XingchiLiveHydratable>(
    rows: readonly T[],
    tokens: ReadonlyMap<string, XingchiSessionToken>,
    options?: XingchiLiveHydrateOptions,
  ): Promise<{ readonly rows: readonly T[]; readonly readAt: string | null }>;
  /** Every field read during this hydrator's lifetime, one entry per email. */
  patches(): readonly XingchiLivePatch[];
}

export function createXingchiLiveHydrator(
  reads: XingchiLiveReads,
  clock: () => number = Date.now,
): XingchiLiveHydrator {
  const profileCache = new Map<string, Promise<Record<string, unknown> | null>>();
  const checkinCache = new Map<string, Promise<XingchiCheckinState | null>>();
  const patchByEmail = new Map<string, MutableLivePatch>();
  let lastReadAt: string | null = null;

  const profileFor = (key: string, access: string): Promise<Record<string, unknown> | null> => {
    const hit = profileCache.get(key);
    if (hit !== undefined) return hit;
    const pending = reads
      .profile(access)
      .catch(() => null)
      .then((profile) => {
        lastReadAt = new Date(clock()).toISOString();
        return profile;
      });
    profileCache.set(key, pending);
    return pending;
  };

  const checkinFor = (key: string, access: string): Promise<XingchiCheckinState | null> => {
    const hit = checkinCache.get(key);
    if (hit !== undefined) return hit;
    const pending = reads
      .checkin(access)
      .catch(() => null)
      .then((state) => {
        lastReadAt = new Date(clock()).toISOString();
        return state;
      });
    checkinCache.set(key, pending);
    return pending;
  };

  const patchFor = (key: string, email: string): MutableLivePatch => {
    const existing = patchByEmail.get(key);
    if (existing !== undefined) return existing;
    const created: MutableLivePatch = { email };
    patchByEmail.set(key, created);
    return created;
  };

  const hydrate = async <T extends XingchiLiveHydratable>(
    rows: readonly T[],
    tokens: ReadonlyMap<string, XingchiSessionToken>,
    options: XingchiLiveHydrateOptions = {},
  ): Promise<{ readonly rows: readonly T[]; readonly readAt: string | null }> => {
    const force = options.force === true;
    const before = lastReadAt;
    const hydrated = await Promise.all(
      rows.map(async (row): Promise<T> => {
        if (row.email === null) return row;
        const key = row.email.trim().toLowerCase();
        const token = tokens.get(key);
        if (token === undefined) return row;

        const refreshable = token.refresh.trim().length > 0;
        const expiry = token.expiresAt === null ? Number.NaN : Date.parse(token.expiresAt);
        const expired = Number.isFinite(expiry) && expiry <= clock();
        if (expired && !refreshable) {
          // A dead access token and no way to rotate it: say so, don't ask the
          // vendor a question whose answer is already known.
          return { ...row, authState: "needs_login" };
        }

        let next: T = row;
        const patch = patchFor(key, row.email);
        let vendorAnswered = false;

        if (
          force ||
          row.balance === null ||
          row.frozen === null ||
          row.totalRecharged === null
        ) {
          const profile = await profileFor(key, token.access);
          if (profile !== null) {
            vendorAnswered = true;
            const rawBalance = profile["balance"];
            const rawFrozen = profile["frozen_balance"];
            const rawTotal = profile["total_recharged"];
            const balance =
              typeof rawBalance === "number" && Number.isFinite(rawBalance) ? rawBalance : null;
            const frozen =
              typeof rawFrozen === "number" && Number.isFinite(rawFrozen) ? rawFrozen : null;
            const totalRecharged =
              typeof rawTotal === "number" && Number.isFinite(rawTotal) ? rawTotal : null;
            const status = typeof profile["status"] === "string" ? profile["status"] : null;
            next = {
              ...next,
              balance: force ? balance ?? next.balance : next.balance ?? balance,
              frozen: force ? frozen ?? next.frozen : next.frozen ?? frozen,
              totalRecharged: force
                ? totalRecharged ?? next.totalRecharged
                : next.totalRecharged ?? totalRecharged,
              status: status ?? next.status,
              authState: "ok",
            };
            if (next.balance !== null && (force || patch.balance === undefined))
              patch.balance = next.balance;
            if (next.frozen !== null && (force || patch.frozen === undefined))
              patch.frozen = next.frozen;
            if (next.totalRecharged !== null && (force || patch.totalRecharged === undefined))
              patch.totalRecharged = next.totalRecharged;
            if (next.status !== null && (force || patch.status === undefined))
              patch.status = next.status;
          } else if (!refreshable) {
            // The vendor rejected a token we believed live and nothing can
            // rotate it — the same state as an expired one, reached the hard way.
            return { ...next, authState: "needs_login" };
          }
        }

        // The check-in read only makes sense behind a working session; a
        // snapshot-recorded balance is enough evidence to try it.
        if ((force || next.checkin === null) && (vendorAnswered || next.balance !== null)) {
          const state = await checkinFor(key, token.access);
          if (state !== null) {
            next = { ...next, checkin: state, authState: "ok" };
            patch.checkin = state;
          }
        }

        return next;
      }),
    );

    return { rows: hydrated, readAt: lastReadAt !== before ? lastReadAt : null };
  };

  return {
    hydrate,
    patches: () => [...patchByEmail.values()],
  };
}
