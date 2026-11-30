/**
 * Warms the xingchi balance cache the dashboard reads.
 *
 * Runs on a host timer and ad-hoc from either the project root or
 * `Cartethyia-dev`. The session module resolves its accounts file against the
 * process cwd, so this script first walks up to the layout that actually holds
 * `data/`; that keeps the snapshot self-contained no matter which tree it is
 * launched from.
 *
 * Usage: bun run scripts/xingchi-balance.ts [--out <path>]
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  readCheckinState,
  readProfile,
  refreshAllAccounts,
} from "../src/providers/integrations/xingchi/xingchi-session";

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

/** The first layout that owns the accounts file also owns this run's cwd. */
function resolveProjectRoot(): string {
  const candidates = [
    process.cwd(),
    resolve(process.cwd(), ".."),
    resolve(process.cwd(), "..", ".."),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "data", "xingchi-accounts.json"))) return candidate;
  }
  return process.cwd();
}

const projectRoot = resolveProjectRoot();
process.chdir(projectRoot);

const outPath = resolve(arg("--out", join(projectRoot, "data", "xingchi-balance.json")));

interface AccountSnapshot {
  readonly email: string;
  readonly balance: number | null;
  readonly frozen: number | null;
  readonly totalRecharged: number | null;
  readonly status: string | null;
  readonly checkin: {
    readonly enabled: boolean;
    readonly claimedToday: boolean;
    readonly amount: number | null;
    readonly nextClaimAt: string | null;
  } | null;
  readonly error: string | null;
}

const outcomes = await refreshAllAccounts();
const accounts: AccountSnapshot[] = [];

for (const outcome of outcomes) {
  if (outcome.access === null) {
    accounts.push({
      email: outcome.email,
      balance: null,
      frozen: null,
      totalRecharged: null,
      status: null,
      checkin: null,
      error: outcome.error ?? "refresh rejected — re-import in the browser",
    });
    continue;
  }
  const profile = await readProfile(outcome.access);
  if (profile === null) {
    accounts.push({
      email: outcome.email,
      balance: null,
      frozen: null,
      totalRecharged: null,
      status: null,
      checkin: null,
      error: "profile unavailable",
    });
    continue;
  }
  const number = (key: string): number | null =>
    typeof profile[key] === "number" && Number.isFinite(profile[key])
      ? (profile[key] as number)
      : null;
  accounts.push({
    email: outcome.email,
    balance: number("balance"),
    frozen: number("frozen_balance"),
    totalRecharged: number("total_recharged"),
    status: typeof profile["status"] === "string" ? (profile["status"] as string) : null,
    checkin: await readCheckinState(outcome.access),
    error: null,
  });
}

const healthy = accounts.filter((account) => account.error === null);
const payload = {
  updatedAt: new Date().toISOString(),
  accounts,
  totalBalance: healthy.reduce((sum, account) => sum + (account.balance ?? 0), 0),
  healthy: healthy.length,
  total: accounts.length,
};

await mkdir(dirname(outPath), { recursive: true });
const tmp = `${outPath}.tmp`;
await writeFile(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
await rename(tmp, outPath);
await chmod(outPath, 0o600);
console.log(
  `[xingchi-balance] ${healthy.length}/${accounts.length} accounts, total ${payload.totalBalance.toFixed(2)}`,
);
