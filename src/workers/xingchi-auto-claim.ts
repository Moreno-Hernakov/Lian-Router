/**
 * Automatic xingchi daily check-in.
 *
 * The vendor grants a free credit package once per vendor day. When the
 * operator opts in, this task claims it for every stored account without
 * anyone opening the dashboard.
 *
 * Scheduling is snapshot-driven, not clock-blind: the balance snapshot already
 * carries each account's `nextClaimAt`, so a tick with nothing due is a file
 * read and no upstream work. Only when at least one account is due does the
 * task refresh sessions (refresh tokens are single-use, so an unnecessary
 * rotation is not free) and post the claim. An account whose state is unknown
 * — no snapshot row yet, or a failed refresh — gets at most one attempt per
 * vendor day, so a dead token retries tomorrow instead of every tick.
 *
 * Vendor day is UTC+8: the snapshot's `nextClaimAt` values land on midnight
 * +08:00, and keying the retry marker on UTC would hold an account for eight
 * hours after its grant went live again.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { ownedXingchiLegacyEmails, refreshOwnedXingchiLegacySessions } from "../providers/integrations/xingchi/xingchi-legacy-scope";
import { DrizzleXingchiVendorSessionStore } from "../providers/integrations/xingchi/xingchi-vendor-session-store";
import type { LianRouterDatabase } from "../persistence/postgres";
import { consoleSettings, providerAccounts } from "../persistence/schema";
import { bumpSettingsRevision } from "../persistence/tenant-preferences";
import { log } from "../observability/logger";
import {
  claimCheckin,
  refreshAccount,
} from "../providers/integrations/xingchi/xingchi-session";
import {
  readXingchiBalanceSnapshot,
  type XingchiBalanceSnapshotAccount,
} from "../providers/integrations/xingchi/xingchi-balance-snapshot";
import type { ScheduledTaskRegistry } from "./tasks";

export interface XingchiAutoClaimState {
  readonly enabled: boolean;
  readonly lastRunAt: string | null;
  readonly nextRunAt: string | null;
}

/** Vendor-local day boundary, measured in UTC+8 (see the module comment). */
const VENDOR_DAY_OFFSET_MS = 8 * 60 * 60 * 1000;
/** A 5-minute tick keeps a due claim close to `nextClaimAt` without polling hard. */
const TICK_INTERVAL_MS = 5 * 60 * 1000;
/** Long enough that boot's own migrations and seeding settle first. */
const STARTUP_DELAY_MS = 20 * 1000;

let lastRunAt: string | null = null;
let nextRunAt: string | null = null;
let inFlight: Promise<void> | null = null;
/** email (or `*` for "no snapshot rows") → vendor day already attempted. */
const attemptedOnDay = new Map<string, string>();

function vendorDayKey(timestampMs: number): string {
  return new Date(timestampMs + VENDOR_DAY_OFFSET_MS).toISOString().slice(0, 10);
}

/** The next vendor midnight as an ISO instant, for the state endpoint. */
function nextVendorMidnight(timestampMs: number): string {
  const shifted = timestampMs + VENDOR_DAY_OFFSET_MS;
  const next = Math.floor(shifted / 86_400_000) * 86_400_000 + 86_400_000;
  return new Date(next - VENDOR_DAY_OFFSET_MS).toISOString();
}

/**
 * Reads the flag across the settings rows.
 *
 * The scheduler is process-wide while the preference is tenant-scoped; with
 * one console row per tenant, "any tenant opted in" is the only answer that
 * cannot silently leave an operator's toggle doing nothing.
 */
export async function readXingchiAutoClaim(db: LianRouterDatabase): Promise<boolean> {
  const rows = await db
    .select({ preferences: consoleSettings.preferences })
    .from(consoleSettings);
  return rows.some((row) => row.preferences?.xingchiAutoClaim === true);
}

/** Persists the toggle into one tenant's preferences bag. */
export async function setXingchiAutoClaim(
  db: LianRouterDatabase,
  tenantId: string,
  enabled: boolean,
): Promise<void> {
  const now = new Date();
  const patch = JSON.stringify({ xingchiAutoClaim: enabled });
  await db
    .insert(consoleSettings)
    .values({ tenantId, preferences: { xingchiAutoClaim: enabled }, updatedAt: now })
    .onConflictDoUpdate({
      target: consoleSettings.tenantId,
      // Merge so runtime settings owned by other writers survive the toggle.
      set: {
        preferences: sql`${consoleSettings.preferences} || ${patch}::jsonb`,
        updatedAt: now,
      },
    });
  bumpSettingsRevision();
}

/** The earliest future `nextClaimAt` across accounts, or null when none is scheduled. */
function nextScheduledClaim(
  accounts: readonly XingchiBalanceSnapshotAccount[],
  nowMs: number,
): string | null {
  let earliest = Number.POSITIVE_INFINITY;
  for (const account of accounts) {
    if (account.checkin === null || !account.checkin.enabled) continue;
    const raw = account.checkin.nextClaimAt;
    if (raw === null) continue;
    const at = Date.parse(raw);
    if (Number.isFinite(at) && at > nowMs && at < earliest) earliest = at;
  }
  return Number.isFinite(earliest) ? new Date(earliest).toISOString() : null;
}

/** True when this account's grant is claimable now by the snapshot's own clock. */
function isDue(
  account: XingchiBalanceSnapshotAccount,
  nowMs: number,
  day: string,
): boolean {
  if (account.checkin !== null && !account.checkin.enabled) return false;
  const raw = account.checkin?.nextClaimAt ?? null;
  const at = raw === null ? Number.NaN : Date.parse(raw);
  if (Number.isFinite(at)) return at <= nowMs;
  // No schedule to trust: fall back to one attempt per vendor day so a broken
  // account cannot consume a refresh on every tick.
  return attemptedOnDay.get(account.email) !== day;
}

/** Refreshes every session once, then claims each due account. Errors stay per-account. */
async function attemptAutoClaim(db: LianRouterDatabase): Promise<void> {
  const settings = await db.select({tenantId:consoleSettings.tenantId,preferences:consoleSettings.preferences}).from(consoleSettings);
  const tenantStore = new DrizzleXingchiVendorSessionStore(db);
  for (const setting of settings) {
    if (!setting.tenantId || setting.preferences?.xingchiAutoClaim !== true) continue;
    const today=vendorDayKey(Date.now());
    for (const session of await tenantStore.list(setting.tenantId)) {
      const identityKey=`tenant:${setting.tenantId}:${session.id}`;
      if (attemptedOnDay.get(identityKey)===today) continue;
      const token=await tenantStore.usableToken(setting.tenantId,session.id);
      attemptedOnDay.set(identityKey,today);
      if (token!==null) await claimCheckin(token.email,token.access).catch(()=>undefined);
    }
  }
  if (!(await readXingchiAutoClaim(db))) return;
  const optedInTenants=new Set(settings.filter(setting=>setting.preferences?.xingchiAutoClaim===true&&setting.tenantId!==null).map(setting=>setting.tenantId));
  const legacyRows=await db.select({tenantId:providerAccounts.tenantId,vendorSessionId:providerAccounts.vendorSessionId,email:providerAccounts.accountEmail}).from(providerAccounts).where(and(eq(providerAccounts.providerId,"xingchi"),isNull(providerAccounts.vendorSessionId)));
  const enabledTenantIds=new Set([...optedInTenants].filter((id): id is string=>id!==null));
  const authorizedLegacyEmails=new Set(ownedXingchiLegacyEmails(legacyRows,enabledTenantIds));
  if(authorizedLegacyEmails.size===0)return;
  const nowMs = Date.now();
  const day = vendorDayKey(nowMs);
  const snapshot = await readXingchiBalanceSnapshot();
  const accounts = (snapshot?.accounts ?? []).filter(row=>authorizedLegacyEmails.has(row.email.trim().toLowerCase()));

  if (accounts.length === 0) {
    if (attemptedOnDay.get("*") === day) return;
  } else {
    const due = accounts.filter((account) => isDue(account, nowMs, day));
    if (due.length === 0) {
      nextRunAt = nextScheduledClaim(accounts, nowMs);
      return;
    }
  }

  log.info(
    `[xingchi-auto-claim] sweep start: ${
      accounts.length === 0 ? "snapshot unavailable" : `${accounts.filter((a) => isDue(a, nowMs, day)).length} account(s) due`
    }`,
  );
  const outcomes = await refreshOwnedXingchiLegacySessions(legacyRows,enabledTenantIds,async email=>await refreshAccount(email)??{email,access:null,error:"Session needs sign-in"});
  const accessByEmail = new Map(
    outcomes
      .filter((outcome) => outcome.access !== null)
      .map((outcome) => [outcome.email, outcome.access as string]),
  );
  // An empty snapshot means the target list is "whatever the account file
  // resolved"; otherwise only accounts the snapshot said were due are claimed.
  const targets =
    accounts.length === 0
      ? outcomes.map((outcome) => outcome.email)
      : accounts.filter((account) => isDue(account, nowMs, day)).map((account) => account.email);

  for (const email of targets) {
    const access = accessByEmail.get(email);
    if (access === undefined) {
      const reason = outcomes.find((outcome) => outcome.email === email)?.error ?? "no access token";
      log.error(`[xingchi-auto-claim] ${email} refresh failed: ${reason}`);
      attemptedOnDay.set(email, day);
      continue;
    }
    try {
      const result = await claimCheckin(email, access);
      const amount = result.amount === null ? "" : ` (${result.amount})`;
      if (result.state === "claimed" || result.state === "already") {
        log.info(`[xingchi-auto-claim] ${email} ${result.state}${amount}`);
      } else {
        log.error(`[xingchi-auto-claim] ${email} ${result.state}: ${result.message}`);
      }
    } catch (error) {
      log.error(`[xingchi-auto-claim] ${email} claim threw`, error as Error);
    }
    attemptedOnDay.set(email, day);
  }
  if (accounts.length === 0) attemptedOnDay.set("*", day);

  lastRunAt = new Date().toISOString();
  // The snapshot is updated by the collector, not here, so the honest next
  // expectation after a pass that found something due is the vendor midnight.
  nextRunAt = nextVendorMidnight(nowMs);
}

/**
 * One pass, coalesced: a manual toggle and a ticking scheduler share the same
 * in-flight promise instead of racing two session refreshes over one token.
 */
export function runXingchiAutoClaim(db: LianRouterDatabase): Promise<void> {
  if (inFlight !== null) return inFlight;
  inFlight = (async () => {
    try {
      await attemptAutoClaim(db);
    } catch (error) {
      // A scheduling failure must not kill the timer; the next tick retries.
      log.error("[xingchi-auto-claim] sweep failed", error as Error);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Current state for the console endpoint. */
export async function describeXingchiAutoClaim(
  db: LianRouterDatabase,
): Promise<XingchiAutoClaimState> {
  const enabled = await readXingchiAutoClaim(db);
  if (!enabled) return { enabled, lastRunAt: null, nextRunAt: null };
  let next = nextRunAt;
  if (next === null) {
    const snapshot = await readXingchiBalanceSnapshot();
    const accounts = snapshot?.accounts ?? [];
    next = nextScheduledClaim(accounts, Date.now()) ?? nextVendorMidnight(Date.now());
  }
  return { enabled, lastRunAt, nextRunAt: next };
}

/**
 * Registers the recurring task and a one-shot startup pass.
 *
 * The startup pass is separate from the interval because the registry's first
 * tick lands a whole interval after boot; an operator who just enabled the
 * toggle should see a claim today, not after the next restart's tick.
 */
export function registerXingchiAutoClaimTask(
  scheduledTasks: ScheduledTaskRegistry,
  db: LianRouterDatabase,
): void {
  scheduledTasks.register({
    name: "xingchi-auto-claim",
    intervalMs: TICK_INTERVAL_MS,
    run: () => runXingchiAutoClaim(db),
  });
  const startup = setTimeout(() => void runXingchiAutoClaim(db), STARTUP_DELAY_MS);
  if (typeof startup.unref === "function") startup.unref();
}
