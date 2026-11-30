import { describe, expect, test } from "bun:test";
import {
  parseDedicatedBalance,
  parseLottery,
  parseWelfare,
  readXingchiAccountStats,
} from "../../../src/providers/integrations/xingchi/xingchi-stats";
import {
  XINGCHI_DEDICATED_BALANCE_FIXTURE,
  XINGCHI_INVALID_TOKEN_FIXTURE,
  XINGCHI_LOTTERY_FIXTURE,
  XINGCHI_WELFARE_FIXTURE,
} from "../../helpers/xingchi-stats-fixtures";

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Routes each stats path to its captured answer; `status` can simulate death. */
function statsFetch(status: number): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (status !== 200) return jsonResponse(status, XINGCHI_INVALID_TOKEN_FIXTURE);
    if (url.endsWith("/api/v1/user/dedicated-balance")) {
      return jsonResponse(200, XINGCHI_DEDICATED_BALANCE_FIXTURE);
    }
    if (url.endsWith("/api/v1/user/welfare")) return jsonResponse(200, XINGCHI_WELFARE_FIXTURE);
    if (url.endsWith("/api/v1/lottery")) return jsonResponse(200, XINGCHI_LOTTERY_FIXTURE);
    return jsonResponse(404, { code: "NOT_FOUND" });
  }) as typeof fetch;
}

describe("xingchi stats parsers", () => {
  test("dedicated balance turns spend/limit into a percentage and next-grant text", () => {
    const quota = parseDedicatedBalance(XINGCHI_DEDICATED_BALANCE_FIXTURE);
    expect(quota).not.toBeNull();
    expect(quota?.available).toBe(0);
    expect(quota?.nextResetAt).toBe("2026-12-07T00:00:00+08:00");
    const group = quota?.groups[0];
    expect(group?.name).toBe("GPT公益");
    expect(group?.limit).toBe(15000);
    expect(group?.spent).toBeCloseTo(3171.839, 3);
    expect(group?.pct).toBeCloseTo((3171.8390341 / 15000) * 100, 3);
    expect(group?.nextTierText).toBe("Spend 11,828.16 more for 5,000");
  });

  test("welfare marks no tier reached below the first threshold and names the gap", () => {
    const rebates = parseWelfare(XINGCHI_WELFARE_FIXTURE);
    expect(rebates).not.toBeNull();
    expect(rebates?.spentToday).toBeCloseTo(154.127, 3);
    expect(rebates?.todayAmount).toBe(0);
    expect(rebates?.tiers).toHaveLength(6);
    expect(rebates?.tiers.every((tier) => !tier.reached)).toBe(true);
    expect(rebates?.nextTierText).toBe("Spend 445.87 more to get 300");
    expect(rebates?.resetsAt).toBe("2026-12-02T00:00:00+08:00");
  });

  test("welfare flags the tiers today's spend has passed", () => {
    const rebates = parseWelfare({
      data: {
        rebate: {
          spent: 1300,
          rebated: 600,
          tiers: [
            { spend: 600, rebate: 300 },
            { spend: 1200, rebate: 600 },
            { spend: 2400, rebate: 1600 },
          ],
          next_spend: 2400,
          next_rebate: 1600,
          reset_at: "2026-12-02T00:00:00+08:00",
        },
      },
    });
    expect(rebates?.tiers.map((tier) => tier.reached)).toEqual([true, true, false]);
    expect(rebates?.nextTierText).toBe("Spend 1,100 more to get 1,600");
  });

  test("lottery reports spins, boxes and spend progress toward the next spin", () => {
    const wheel = parseLottery(XINGCHI_LOTTERY_FIXTURE);
    expect(wheel).not.toBeNull();
    expect(wheel?.spins).toBe(0);
    expect(wheel?.boxes).toBe(0);
    expect(wheel?.spendProgress).toBeCloseTo((166.3935569 / 500) * 100, 3);
    expect(wheel?.nextSpinText).toBe("Spend 333.61 more for the next spin");
    expect(wheel?.resetsAt).toBe("2026-12-07T00:00:00+08:00");
  });

  test("a malformed payload is rejected rather than read as zeros", () => {
    expect(parseDedicatedBalance("nope")).toBeNull();
    expect(parseWelfare({ data: { activity: {} } })).toBeNull();
    expect(parseLottery(null)).toBeNull();
  });
});

describe("readXingchiAccountStats", () => {
  test("merges the three reads into one typed payload", async () => {
    const result = await readXingchiAccountStats("ops@example.com", "token", statsFetch(200));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stats.email).toBe("ops@example.com");
    expect(result.stats.dedicatedQuota.groups).toHaveLength(1);
    expect(result.stats.rebates.tiers).toHaveLength(6);
    expect(result.stats.wheel.spins).toBe(0);
  });

  test("a 401 becomes needs_login, not a raw status string", async () => {
    const result = await readXingchiAccountStats("ops@example.com", "token", statsFetch(401));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("needs_login");
    expect(result.error).toContain("session expired");
  });

  test("a non-401 failure is reported as an upstream error", async () => {
    const result = await readXingchiAccountStats("ops@example.com", "token", statsFetch(500));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("upstream");
    expect(result.error).toContain("HTTP 500");
  });
});
