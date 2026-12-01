/**
 * The xingchi balance snapshot file.
 *
 * The host's balance timer writes it; the console's balance routes and the
 * auto-claim scheduler only read it. It lives here rather than in either
 * reader so a second consumer cannot drift the layout it probes: the gateway
 * runs with cwd at the project root, while a `bun run` from `Cartethyia-dev`
 * sits one level down, and both layouts must keep resolving.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface XingchiBalanceSnapshotCheckin {
  readonly enabled: boolean;
  readonly claimedToday: boolean;
  readonly amount: number | null;
  readonly nextClaimAt: string | null;
}

export interface XingchiBalanceSnapshotAccount {
  readonly email: string;
  /** Written by the host balance script; absent in older snapshots. */
  readonly balance?: number | null;
  readonly frozen?: number | null;
  readonly totalRecharged?: number | null;
  readonly status?: string | null;
  readonly checkin: XingchiBalanceSnapshotCheckin | null;
  readonly error: string | null;
}

export interface XingchiBalanceSnapshot {
  readonly updatedAt?: string;
  readonly accounts?: readonly XingchiBalanceSnapshotAccount[];
  readonly totalBalance?: number;
  readonly healthy?: number;
  readonly total?: number;
}

/** Every layout the snapshot can live in, in probe order. */
function snapshotCandidates(): string[] {
  return [
    process.env["XINGCHI_BALANCE_FILE"] ?? "",
    join(process.cwd(), "data", "xingchi-balance.json"),
    join(process.cwd(), "..", "data", "xingchi-balance.json"),
  ].filter((candidate) => candidate.length > 0);
}

/**
 * Reads the snapshot by probing the layouts it can live in. A missing or
 * malformed file is an empty read, not an error — callers render or schedule
 * the offline state instead of failing.
 */
export async function readXingchiBalanceSnapshot(): Promise<XingchiBalanceSnapshot | null> {
  for (const candidate of snapshotCandidates()) {
    try {
      const parsed: unknown = JSON.parse(await readFile(candidate, "utf8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as XingchiBalanceSnapshot;
      }
    } catch {
      // Try the next layout.
    }
  }
  return null;
}

/**
 * Rewrites the snapshot the dashboard reads, so a live read from the console
 * and the host timer converge on the same file instead of the console showing
 * a fresher number only until the next poll replaces it with the cache.
 *
 * Atomic: the write goes to a sibling temporary file and is renamed into
 * place, so a reader never observes a half-written JSON document.
 */
export async function writeXingchiBalanceSnapshot(snapshot: XingchiBalanceSnapshot): Promise<boolean> {
  const target = snapshotCandidates()[0];
  if (target === undefined) return false;
  try {
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, target);
    return true;
  } catch {
    return false;
  }
}

/** One address as a live read found it, ready to fold into the snapshot. */
export interface XingchiLiveSnapshotPatch {
  readonly email: string;
  readonly balance?: number;
  readonly frozen?: number;
  readonly totalRecharged?: number;
  readonly status?: string;
  readonly checkin?: XingchiBalanceSnapshotCheckin;
}

/**
 * Folds a live read into the snapshot file.
 *
 * The card's footer, the auto-claim scheduler and the check-in route all read
 * `updatedAt` here. Without this write-back a live read would be true for one
 * response and then vanish, and the footer would keep saying "never" while the
 * numbers on screen were fresh. Only the addresses that were actually read are
 * touched; every other row is carried through untouched.
 *
 * Two writers share this file (the host timer and this route), so the write is
 * a tmp file plus an atomic rename with the same 0600 mode the timer uses: a
 * reader sees either the old file or the new one, never a half-written one.
 * Last writer wins, and both write the same shape.
 */
export async function recordXingchiLiveRead(
  patches: readonly XingchiLiveSnapshotPatch[],
  updatedAt: string,
): Promise<boolean> {
  if (patches.length === 0) return false;
  const current = await readXingchiBalanceSnapshot();
  const byEmail = new Map<string, XingchiBalanceSnapshotAccount>();
  for (const account of current?.accounts ?? []) {
    const key = account.email.trim().toLowerCase();
    if (key.length > 0) byEmail.set(key, account);
  }
  for (const patch of patches) {
    const key = patch.email.trim().toLowerCase();
    if (key.length === 0) continue;
    const existing = byEmail.get(key);
    byEmail.set(key, {
      email: patch.email,
      balance: patch.balance ?? existing?.balance ?? null,
      frozen: patch.frozen ?? existing?.frozen ?? null,
      totalRecharged: patch.totalRecharged ?? existing?.totalRecharged ?? null,
      status: patch.status ?? existing?.status ?? null,
      checkin: patch.checkin ?? existing?.checkin ?? null,
      error: null,
    });
  }
  const accounts = [...byEmail.values()];
  const healthy = accounts.filter((account) => account.error === null);
  const payload: XingchiBalanceSnapshot = {
    updatedAt,
    accounts,
    totalBalance: healthy.reduce((sum, account) => sum + (account.balance ?? 0), 0),
    healthy: healthy.length,
    total: accounts.length,
  };
  const target = snapshotCandidates()[0];
  if (target === undefined) return false;
  try {
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, target);
    await chmod(target, 0o600);
    return true;
  } catch {
    return false;
  }
}
