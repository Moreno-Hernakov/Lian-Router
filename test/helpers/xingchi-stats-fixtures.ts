/**
 * Captured xingchiapi.com answers for one live account (2026-12-01).
 *
 * Fetched with the dashboard session JWT from the vendor dashboard itself:
 *   GET /api/v1/user/dedicated-balance
 *   GET /api/v1/user/welfare
 *   GET /api/v1/lottery
 * Numbers are vendor-cents of balance; display precision is the UI's job.
 */

export const XINGCHI_DEDICATED_BALANCE_FIXTURE = {
  code: 0,
  message: "success",
  data: {
    enabled: true,
    balance: 0,
    week_start: "2026-11-30T00:00:00+08:00",
    week_end: "2026-12-07T00:00:00+08:00",
    groups: [
      {
        group_id: 3,
        group_name: "GPT公益",
        spent: 3171.8390341,
        granted: 0,
        per: 15000,
        amount: 5000,
        next_at: 11828.1609659,
      },
    ],
    spend_groups: ["Astra-专属余额"],
  },
};

export const XINGCHI_WELFARE_FIXTURE = {
  code: 0,
  message: "success",
  data: {
    rebate: {
      enabled: true,
      day: "2026-12-01",
      spent: 154.1270081,
      rebated: 0,
      tiers: [
        { spend: 600, rebate: 300 },
        { spend: 1200, rebate: 600 },
        { spend: 2400, rebate: 1600 },
        { spend: 4800, rebate: 3300 },
        { spend: 9600, rebate: 9600 },
        { spend: 15000, rebate: 20000 },
      ],
      next_spend: 600,
      next_rebate: 300,
      reset_at: "2026-12-02T00:00:00+08:00",
    },
    activity: { enabled: false, exempt: false },
  },
};

export const XINGCHI_LOTTERY_FIXTURE = {
  code: 0,
  message: "success",
  data: {
    enabled: true,
    consume_per_ticket: 500,
    prizes: [
      { label: "盲盒次数+1", kind: "blind_box", amount: 0, weight: 100 },
      { label: "谢谢参与", kind: "balance", amount: 0, weight: 665 },
      { label: "20", kind: "balance", amount: 20, weight: 475 },
      { label: "50", kind: "balance", amount: 50, weight: 380 },
      { label: "100", kind: "balance", amount: 100, weight: 228 },
      { label: "300", kind: "balance", amount: 300, weight: 114 },
      { label: "1000", kind: "balance", amount: 1000, weight: 38 },
    ],
    available_tickets: 0,
    available_blind_boxes: 0,
    total_tickets: 6,
    used_tickets: 6,
    consumed_toward_next: 166.3935569,
    week_start: "2026-11-30",
    reset_at: "2026-12-07T00:00:00+08:00",
    daily_limit: 0,
    draws_today: 0,
    remaining_today: 0,
    recent_draws: [
      {
        id: 5555,
        user_id: 68775,
        prize_index: 2,
        prize_label: "20",
        prize_kind: "balance",
        prize_amount: 20,
        created_at: "2026-11-30T22:56:57.798244+08:00",
      },
    ],
  },
};

/** The vendor's dead-session answer on every `/api/v1/user/*` read. */
export const XINGCHI_INVALID_TOKEN_FIXTURE = {
  code: "INVALID_TOKEN",
  message: "Invalid token",
};
