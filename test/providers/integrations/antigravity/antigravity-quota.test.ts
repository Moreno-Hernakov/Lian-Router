import { describe, expect, test } from "bun:test";

import { fetchAntigravityQuota } from "../../../../src/providers/integrations/antigravity/antigravity-quota";

/**
 * The live `retrieveUserQuotaSummary` shape, captured from the account this
 * fork serves. The client renders it as two model groups, each with a weekly
 * and a five-hour limit; the adapter answered with a flat "Google"/"Claude"
 * row because the parser only knew the legacy per-model `quotaInfo` shape.
 */
const QUOTA_SUMMARY = {
  groups: [
    {
      displayName: "Gemini Models",
      description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen",
      buckets: [
        {
          bucketId: "gemini-weekly",
          displayName: "Weekly Limit Remaining",
          window: "weekly",
          resetTime: "2026-12-14T21:01:04Z",
          remainingFraction: 0.8063676,
        },
        {
          bucketId: "gemini-5h",
          displayName: "Five Hour Limit Remaining",
          window: "5h",
          resetTime: "2026-12-08T15:49:06Z",
          remainingFraction: 0.85831684,
        },
      ],
    },
    {
      displayName: "Claude and GPT models",
      description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
      buckets: [
        {
          bucketId: "3p-weekly",
          displayName: "Weekly Limit Remaining",
          window: "weekly",
          resetTime: "2026-12-15T01:29:17Z",
          remainingFraction: 0.48761523,
        },
        {
          bucketId: "3p-5h",
          displayName: "Five Hour Limit Remaining",
          window: "5h",
          resetTime: "2026-12-08T18:23:25Z",
          remainingFraction: 0.9908496,
        },
      ],
    },
  ],
};

function fetcherFor(summary: unknown, models: unknown = { models: {} }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    return String(url).includes("retrieveUserQuotaSummary")
      ? Response.json(summary)
      : Response.json(models);
  }) as unknown as typeof fetch;
}

describe("Antigravity quota summary", () => {
  test("reports each model group's weekly and 5h windows", async () => {
    const quota = await fetchAntigravityQuota("token", fetcherFor(QUOTA_SUMMARY));
    expect(quota.error).toBeNull();
    expect(quota.windows.map((window) => window.label)).toEqual([
      "Gemini Models · Weekly limit",
      "Gemini Models · 5h limit",
      "Claude and GPT models · Weekly limit",
      "Claude and GPT models · 5h limit",
    ]);
  });

  test("keeps the remaining fraction and reset time per window", async () => {
    const quota = await fetchAntigravityQuota("token", fetcherFor(QUOTA_SUMMARY));
    const byLabel = new Map(quota.windows.map((window) => [window.label, window]));
    const geminiWeekly = byLabel.get("Gemini Models · Weekly limit");
    expect(geminiWeekly?.remainingPercent).toBeCloseTo(80.64, 1);
    expect(geminiWeekly?.usedPercent).toBeCloseTo(19.36, 1);
    expect(geminiWeekly?.resetsAt).toBe("2026-12-14T21:01:04.000Z");
    const claudeWeekly = byLabel.get("Claude and GPT models · Weekly limit");
    expect(claudeWeekly?.remainingPercent).toBeCloseTo(48.76, 1);
    expect(claudeWeekly?.resetsAt).toBe("2026-12-15T01:29:17.000Z");
  });

  test("falls back to the legacy per-model shape when no groups are served", async () => {
    const quota = await fetchAntigravityQuota(
      "token",
      fetcherFor({}, {
        models: {
          "gemini-4-hydrogen-medium": {
            quotaInfo: { remainingFraction: 0.5, resetTime: "2026-12-08T15:49:06Z" },
          },
        },
      }),
    );
    expect(quota.windows.length).toBeGreaterThan(0);
    expect(quota.windows[0]?.label).toContain("Google");
  });
});
