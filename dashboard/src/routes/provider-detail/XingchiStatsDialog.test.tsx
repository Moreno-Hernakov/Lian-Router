import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { XingchiAccountStats } from "../../lib/hooks/quota";
import { XingchiStatsPanels } from "./XingchiStatsDialog";

/** Values shaped exactly like the console route's typed payload. */
const STATS: XingchiAccountStats = {
  email: "ops@example.com",
  dedicatedQuota: {
    available: 0,
    nextResetAt: "2026-12-07T00:00:00+08:00",
    groups: [
      {
        name: "GPT公益",
        spent: 3171.8390341,
        limit: 15000,
        pct: 21.1456,
        weekSpent: 3171.8390341,
        nextTierText: "Spend 11,828.16 more for 5,000",
      },
    ],
  },
  rebates: {
    todayAmount: 0,
    spentToday: 1300,
    nextTierText: "Spend 1,100 more to get 1,600",
    tiers: [
      { spend: 600, reward: 300, reached: true },
      { spend: 1200, reward: 600, reached: true },
      { spend: 2400, reward: 1600, reached: false },
      { spend: 4800, reward: 3300, reached: false },
      { spend: 9600, reward: 9600, reached: false },
      { spend: 15000, reward: 20000, reached: false },
    ],
    resetsAt: "2026-12-02T00:00:00+08:00",
  },
  wheel: {
    spins: 2,
    boxes: 1,
    spendProgress: 33,
    nextSpinText: "2 spins ready",
    resetsAt: "2026-12-07T00:00:00+08:00",
  },
};

function render(): string {
  return renderToStaticMarkup(createElement(XingchiStatsPanels, { stats: STATS }));
}

describe("xingchi stats panels", () => {
  test("renders the three reference panels with their headings", () => {
    const markup = render();
    expect(markup).toContain("Dedicated Quota");
    expect(markup).toContain("Spend More, Earn More");
    expect(markup).toContain("Lucky Wheel · Blind Box");
  });

  test("dedicated quota shows available, reset wording and the per-group line", () => {
    const markup = render();
    expect(markup).toContain("Available now");
    expect(markup).toContain("Resets every Monday at 00:00 Beijing time.");
    expect(markup).toContain("07 Dec 2026, 00:00");
    expect(markup).toContain("GPT公益");
    expect(markup).toContain("3,171.84 per 15,000 spent");
    expect(markup).toContain("11,828.16 more for 5,000");
    expect(markup).toContain("3,171.84 spent this week");
  });

  test("rebate panel lists every tier and marks reached ones only", () => {
    const markup = render();
    expect(markup).toContain("Rebated today");
    expect(markup).toContain("Spent today 1,300");
    for (const tier of ["600 → 300", "1,200 → 600", "2,400 → 1,600", "4,800 → 3,300", "9,600 → 9,600", "15,000 → 20,000"]) {
      expect(markup).toContain(tier);
    }
    // Two tiers reached: their chips carry the success border, the rest do not.
    const reached = markup.match(/border:1px solid var\(--status-success\)/g) ?? [];
    expect(reached).toHaveLength(2);
    expect(markup).toContain("Only today&#x27;s spend counts; resets at");
  });

  test("wheel panel shows both counters and the reset footnote", () => {
    const markup = render();
    expect(markup).toContain("2 spins · Spin");
    expect(markup).toContain("1 boxes · Open");
    expect(markup).toContain("2 spins ready");
    expect(markup).toContain("Resets at");
  });
});
