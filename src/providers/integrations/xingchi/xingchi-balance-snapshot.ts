/**
 * The xingchi balance snapshot file.
 *
 * The host's balance timer writes it; the console's balance routes and the
 * auto-claim scheduler only read it. It lives here rather than in either
 * reader so a second consumer cannot drift the layout it probes: the gateway
 * runs with cwd at the project root, while a `bun run` from `Cartethyia-dev`
 * sits one level down, and both layouts must keep resolving.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

/**
 * Reads the snapshot by probing the layouts it can live in. A missing or
 * malformed file is an empty read, not an error — callers render or schedule
 * the offline state instead of failing.
 */
export async function readXingchiBalanceSnapshot(): Promise<XingchiBalanceSnapshot | null> {
  const candidates = [
    process.env["XINGCHI_BALANCE_FILE"],
    join(process.cwd(), "data", "xingchi-balance.json"),
    join(process.cwd(), "..", "data", "xingchi-balance.json"),
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.length === 0) continue;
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
  const candidates = [
    process.env["XINGCHI_BALANCE_FILE"],
    join(process.cwd(), "data", "xingchi-balance.json"),
    join(process.cwd(), "..", "data", "xingchi-balance.json"),
  ];
  const target = candidates.find((candidate) => candidate !== undefined && candidate.length > 0);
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
