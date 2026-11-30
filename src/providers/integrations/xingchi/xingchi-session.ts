/**
 * xingchi dashboard sessions.
 *
 * The gateway stores `sk-` keys for inference, and those only authenticate
 * `/v1/*`. Everything that reads account state — balance, daily check-in —
 * lives behind `/api/v1/user/*`, which accepts a dashboard session JWT and
 * nothing else; an `sk-` key answers `401 INVALID_TOKEN` there. A session JWT
 * lasts a day, so the durable credential is the refresh token.
 *
 * **Refresh tokens are single-use.** `/api/v1/auth/refresh` retires the token
 * it was handed and answers with the next pair, so every caller must persist
 * the replacement before doing anything else. That is why the rotation write
 * sits immediately after the refresh and outside any later `try`: a failure
 * further down must not leave the file holding a token the vendor has already
 * killed.
 *
 * Two processes touch the file — the host's balance timer and a dashboard
 * check-in click — so every refresh runs under an exclusive lock file. Without
 * it, both would present the same token, one would win, and the loser would
 * burn the credential for good.
 */
import { readFile, writeFile, rename, chmod, unlink, open, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";

export const XINGCHI_BASE = "https://xingchiapi.com";

export interface XingchiAccount {
  email: string;
  refresh_token: string;
  refreshed_at?: string;
}

export interface XingchiCheckinState {
  readonly enabled: boolean;
  readonly claimedToday: boolean;
  readonly amount: number | null;
  readonly nextClaimAt: string | null;
}

const REFRESH_TIMEOUT_MS = 20_000;
const LOCK_STALE_MS = 90_000;

const accountsPath = (): string =>
  join(process.cwd(), "data", "xingchi-accounts.json");
const lockPath = (): string => `${accountsPath()}.lock`;

async function readAccounts(): Promise<XingchiAccount[]> {
  const raw = await readFile(accountsPath(), "utf8");
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? (parsed as XingchiAccount[]) : [];
}

async function writeAccounts(accounts: XingchiAccount[]): Promise<void> {
  const target = accountsPath();
  const tmp = `${target}.tmp`;
  await writeFile(tmp, JSON.stringify(accounts, null, 2), { mode: 0o600 });
  await rename(tmp, target);
  await chmod(target, 0o600);
}

/** Exclusive lock; a lock older than the stale window is reclaimed. */
async function withLock<T>(work: () => Promise<T>): Promise<T> {
  const path = lockPath();
  for (;;) {
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.close();
      break;
    } catch {
      const info = await stat(path).catch(() => null);
      if (info !== null && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await unlink(path).catch(() => undefined);
        continue;
      }
      await sleep(250);
    }
  }
  try {
    return await work();
  } finally {
    await unlink(path).catch(() => undefined);
  }
}

interface RefreshOutcome {
  readonly email: string;
  readonly access: string | null;
  readonly error: string | null;
}

/**
 * Refreshes every account, persisting each rotation as it lands.
 *
 * Returns per-account outcomes rather than throwing: one dead refresh token
 * must not hide the nine accounts that still work.
 */
export async function refreshAllAccounts(
  fetcher: typeof fetch = fetch,
): Promise<RefreshOutcome[]> {
  return withLock(async () => {
    let accounts: XingchiAccount[];
    try {
      accounts = await readAccounts();
    } catch {
      return [];
    }
    const outcomes: RefreshOutcome[] = [];
    let dirty = false;
    for (const account of accounts) {
      try {
        const res = await fetcher(`${XINGCHI_BASE}/api/v1/auth/refresh`, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "omp/19.3.0" },
          body: JSON.stringify({ refresh_token: account.refresh_token }),
          signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
        });
        const body = res.ok ? ((await res.json()) as Record<string, unknown>) : null;
        const data = (body?.["data"] ?? body ?? {}) as Record<string, unknown>;

        const nextRefresh = data["refresh_token"];
        if (typeof nextRefresh === "string" && nextRefresh.length > 0) {
          if (nextRefresh !== account.refresh_token) {
            account.refresh_token = nextRefresh;
            account.refreshed_at = new Date().toISOString();
            dirty = true;
            await writeAccounts(accounts);
          }
        }

        const access = data["access_token"] ?? data["token"];
        outcomes.push({
          email: account.email,
          access: typeof access === "string" && access.length > 0 ? access : null,
          error:
            typeof access === "string" && access.length > 0
              ? null
              : `refresh HTTP ${res.status}`,
        });
      } catch (error) {
        outcomes.push({
          email: account.email,
          access: null,
          error: String(error).slice(0, 120),
        });
      }
    }
    if (dirty) await writeAccounts(accounts);
    return outcomes;
  });
}

export async function readProfile(
  access: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
  const res = await fetcher(`${XINGCHI_BASE}/api/v1/user/profile`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as Record<string, unknown>;
  return (body["data"] ?? null) as Record<string, unknown> | null;
}

export async function readCheckinState(
  access: string,
  fetcher: typeof fetch = fetch,
): Promise<XingchiCheckinState | null> {
  const res = await fetcher(`${XINGCHI_BASE}/api/v1/user/checkin`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as Record<string, unknown>;
  const data = (body["data"] ?? body) as Record<string, unknown>;
  return {
    enabled: data["enabled"] === true,
    claimedToday: data["claimed_today"] === true,
    amount: typeof data["amount"] === "number" ? data["amount"] : null,
    nextClaimAt: typeof data["next_claim_at"] === "string" ? data["next_claim_at"] : null,
  };
}

export interface XingchiClaimResult {
  readonly email: string;
  readonly state: "claimed" | "already" | "disabled" | "failed";
  readonly amount: number | null;
  readonly message: string;
}

/** Posts the daily claim. A 409 is success in disguise: the credit is there. */
export async function claimCheckin(
  email: string,
  access: string,
  fetcher: typeof fetch = fetch,
): Promise<XingchiClaimResult> {
  const res = await fetcher(`${XINGCHI_BASE}/api/v1/user/checkin`, {
    method: "POST",
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });
  const raw = await res.text();
  let code: string | null = null;
  let amount: number | null = null;
  try {
    const body = JSON.parse(raw) as Record<string, unknown>;
    const data = (body["data"] ?? body) as Record<string, unknown>;
    code = typeof data["reason"] === "string" ? data["reason"] : null;
    if (typeof data["amount"] === "number") amount = data["amount"];
    if (code === null && typeof body["reason"] === "string") code = body["reason"];
  } catch {
    // Non-JSON body: the status code is the only signal.
  }
  if (res.ok) return { email, state: "claimed", amount, message: "Claimed" };
  if (res.status === 409) return { email, state: "already", amount, message: "Already claimed today" };
  if (code !== null && code.includes("DISABLED"))
    return { email, state: "disabled", amount, message: "Check-in disabled for this account" };
  return { email, state: "failed", amount, message: raw.slice(0, 200) || `HTTP ${res.status}` };
}
