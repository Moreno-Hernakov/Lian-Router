/**
 * The xingchi balance snapshot file.
 *
 * The host's balance timer writes it; the console's balance routes and the
 * auto-claim scheduler only read it. It lives here rather than in either
 * reader so a second consumer cannot drift the layout it probes: the gateway
 * runs with cwd at the project root, while a `bun run` from `Cartethyia-dev`
 * sits one level down, and both layouts must keep resolving.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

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
