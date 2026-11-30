/**
 * xingchi vendor statistics — the three panels the vendor dashboard shows.
 *
 * The numbers live in three separate `/api/v1/user/*` reads, not one:
 *   GET /api/v1/user/dedicated-balance  dedicated week quota per group
 *   GET /api/v1/user/welfare            today's rebate tiers
 *   GET /api/v1/lottery                 spins, blind boxes, spend toward next
 *
 * All three accept the dashboard session JWT (not an `sk-` key). A dead token
 * answers `401 {"code":"INVALID_TOKEN"}`, which surfaces here as `needs_login`
 * so the dashboard can say "log in again" instead of echoing a raw status.
 *
 * Parsers are pure and exported so the captured vendor payloads can be tested
 * without a network call.
 */

export const XINGCHI_STATS_TIMEOUT_MS = 20_000;

export interface XingchiDedicatedGroup {
  readonly name: string;
  readonly spent: number;
  readonly limit: number;
  /** Share of the weekly limit already spent, 0–100. */
  readonly pct: number;
  readonly weekSpent: number;
  readonly nextTierText: string;
}

export interface XingchiDedicatedQuota {
  readonly available: number;
  readonly nextResetAt: string | null;
  readonly groups: readonly XingchiDedicatedGroup[];
}

export interface XingchiRebateTier {
  readonly spend: number;
  readonly reward: number;
  readonly reached: boolean;
}

export interface XingchiRebates {
  readonly todayAmount: number;
  readonly spentToday: number;
  readonly nextTierText: string;
  readonly tiers: readonly XingchiRebateTier[];
  readonly resetsAt: string | null;
}

export interface XingchiWheel {
  readonly spins: number;
  readonly boxes: number;
  /** Spend progress toward the next spin, 0–100. */
  readonly spendProgress: number;
  readonly nextSpinText: string;
  readonly resetsAt: string | null;
}

export interface XingchiAccountStats {
  readonly email: string;
  readonly dedicatedQuota: XingchiDedicatedQuota;
  readonly rebates: XingchiRebates;
  readonly wheel: XingchiWheel;
}

export type XingchiStatsResult =
  | { readonly ok: true; readonly stats: XingchiAccountStats }
  | {
      readonly ok: false;
      readonly code: "needs_login" | "upstream";
      readonly error: string;
    };

type Json = Record<string, unknown>;

/** Rounds to cents and trims trailing zeros so the text reads like the vendor's. */
function money(value: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/** The `data` payload of `{code, message, data}`; a bare object is its own payload. */
function payloadOf(raw: unknown): Json | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const body = raw as Json;
  const nested = body["data"];
  return typeof nested === "object" && nested !== null && !Array.isArray(nested)
    ? (nested as Json)
    : body;
}

export function parseDedicatedBalance(raw: unknown): XingchiDedicatedQuota | null {
  const data = payloadOf(raw);
  if (data === null) return null;
  const groups = Array.isArray(data["groups"]) ? data["groups"] : [];
  return {
    available: typeof data["balance"] === "number" ? data["balance"] : 0,
    nextResetAt: typeof data["week_end"] === "string" ? data["week_end"] : null,
    groups: groups.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const group = entry as Json;
      const spent = typeof group["spent"] === "number" ? group["spent"] : 0;
      const limit = typeof group["per"] === "number" ? group["per"] : 0;
      const nextAt = typeof group["next_at"] === "number" ? group["next_at"] : 0;
      const amount = typeof group["amount"] === "number" ? group["amount"] : 0;
      return [
        {
          name:
            typeof group["group_name"] === "string"
              ? group["group_name"]
              : `Group ${typeof group["group_id"] === "number" ? group["group_id"] : ""}`.trim(),
          spent,
          limit,
          pct: limit > 0 ? clampPct((spent / limit) * 100) : 0,
          weekSpent: spent,
          nextTierText:
            nextAt > 0
              ? `Spend ${money(nextAt)} more for ${money(amount)}`
              : `Next grant of ${money(amount)} ready`,
        },
      ];
    }),
  };
}

export function parseWelfare(raw: unknown): XingchiRebates | null {
  const data = payloadOf(raw);
  if (data === null) return null;
  const rebate = data["rebate"];
  if (typeof rebate !== "object" || rebate === null) return null;
  const body = rebate as Json;
  const spentToday = typeof body["spent"] === "number" ? body["spent"] : 0;
  const tiers = (Array.isArray(body["tiers"]) ? body["tiers"] : []).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const tier = entry as Json;
    const spend = typeof tier["spend"] === "number" ? tier["spend"] : 0;
    return [
      {
        spend,
        reward: typeof tier["rebate"] === "number" ? tier["rebate"] : 0,
        reached: spentToday >= spend,
      },
    ];
  });
  const nextSpend = typeof body["next_spend"] === "number" ? body["next_spend"] : 0;
  const nextRebate = typeof body["next_rebate"] === "number" ? body["next_rebate"] : 0;
  return {
    todayAmount: typeof body["rebated"] === "number" ? body["rebated"] : 0,
    spentToday,
    nextTierText:
      nextSpend > spentToday
        ? `Spend ${money(nextSpend - spentToday)} more to get ${money(nextRebate)}`
        : "All tiers reached for today",
    tiers,
    resetsAt: typeof body["reset_at"] === "string" ? body["reset_at"] : null,
  };
}

export function parseLottery(raw: unknown): XingchiWheel | null {
  const data = payloadOf(raw);
  if (data === null) return null;
  if (data["enabled"] === false) {
    return {
      spins: 0,
      boxes: 0,
      spendProgress: 0,
      nextSpinText: "Lucky wheel is disabled",
      resetsAt: typeof data["reset_at"] === "string" ? data["reset_at"] : null,
    };
  }
  const perTicket = typeof data["consume_per_ticket"] === "number" ? data["consume_per_ticket"] : 0;
  const consumed = typeof data["consumed_toward_next"] === "number" ? data["consumed_toward_next"] : 0;
  const spins = typeof data["available_tickets"] === "number" ? data["available_tickets"] : 0;
  return {
    spins,
    boxes: typeof data["available_blind_boxes"] === "number" ? data["available_blind_boxes"] : 0,
    spendProgress: perTicket > 0 ? clampPct((consumed / perTicket) * 100) : 0,
    nextSpinText:
      spins > 0
        ? `${spins} spin${spins === 1 ? "" : "s"} ready`
        : perTicket > 0
          ? `Spend ${money(Math.max(0, perTicket - consumed))} more for the next spin`
          : "Spend more for the next spin",
    resetsAt: typeof data["reset_at"] === "string" ? data["reset_at"] : null,
  };
}

interface Fetched {
  readonly status: number;
  readonly body: unknown;
}

async function getJson(
  path: string,
  access: string,
  fetcher: typeof fetch,
): Promise<Fetched> {
  const res = await fetcher(`https://xingchiapi.com${path}`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: AbortSignal.timeout(XINGCHI_STATS_TIMEOUT_MS),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body: the status code is the only signal.
  }
  return { status: res.status, body };
}

/**
 * Reads the three stats reads for one account.
 *
 * A 401 on any of them is `needs_login` — the session is dead, and reporting
 * it as a flaky upstream would send the operator chasing the wrong problem.
 */
export async function readXingchiAccountStats(
  email: string,
  access: string,
  fetcher: typeof fetch = fetch,
): Promise<XingchiStatsResult> {
  try {
    const [dedicated, welfare, lottery] = await Promise.all([
      getJson("/api/v1/user/dedicated-balance", access, fetcher),
      getJson("/api/v1/user/welfare", access, fetcher),
      getJson("/api/v1/lottery", access, fetcher),
    ]);
    for (const read of [dedicated, welfare, lottery]) {
      if (read.status === 401) {
        return {
          ok: false,
          code: "needs_login",
          error: "xingchi session expired — re-import the account",
        };
      }
      if (read.status !== 200) {
        return {
          ok: false,
          code: "upstream",
          error: `xingchi stats read failed (HTTP ${read.status})`,
        };
      }
    }
    const dedicatedQuota = parseDedicatedBalance(dedicated.body);
    const rebates = parseWelfare(welfare.body);
    const wheel = parseLottery(lottery.body);
    if (dedicatedQuota === null || rebates === null || wheel === null) {
      return { ok: false, code: "upstream", error: "xingchi stats answer was not understood" };
    }
    return { ok: true, stats: { email, dedicatedQuota, rebates, wheel } };
  } catch (error) {
    return { ok: false, code: "upstream", error: String(error).slice(0, 160) };
  }
}
