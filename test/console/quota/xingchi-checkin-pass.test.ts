import { describe, expect, test } from "bun:test";
import {
  runXingchiCheckinPass,
  type XingchiRefreshOutcome,
} from "../../../src/console/quota/xingchi-checkin-pass";
import type { XingchiClaimResult } from "../../../src/providers/integrations/xingchi/xingchi-session";

const FAILED_REFRESH: XingchiRefreshOutcome = {
  email: "dead@example.com",
  access: null,
  error: "refresh HTTP 401",
};

function claimed(email: string, amount = 1.5): XingchiClaimResult {
  return { email, state: "claimed", amount, message: "Claimed" };
}

describe("xingchi check-in pass", () => {
  test("an all-failed refresh pass is a failure, not an empty success", async () => {
    let claims = 0;
    const pass = await runXingchiCheckinPass(
      [FAILED_REFRESH, { ...FAILED_REFRESH, email: "dead2@example.com" }],
      async (email) => {
        claims += 1;
        return claimed(email);
      },
    );
    expect(claims).toBe(0);
    expect(pass.ok).toBe(false);
    expect(pass.results).toHaveLength(2);
    expect(pass.results.every((result) => result.state === "failed")).toBe(true);
    expect(pass.results[0]).toEqual({
      email: "dead@example.com",
      state: "failed",
      amount: null,
      message: "refresh HTTP 401",
    });
  });

  test("a failed refresh keeps its message beside the accounts that worked", async () => {
    const pass = await runXingchiCheckinPass(
      [FAILED_REFRESH, { email: "ops@example.com", access: "a-token", error: null }],
      async (email) => claimed(email),
    );
    expect(pass.ok).toBe(false);
    expect(pass.results.map((result) => [result.email, result.state])).toEqual([
      ["dead@example.com", "failed"],
      ["ops@example.com", "claimed"],
    ]);
    expect(pass.results[0]!.message).toBe("refresh HTTP 401");
  });

  test("a clean pass stays ok", async () => {
    const pass = await runXingchiCheckinPass(
      [
        { email: "a@example.com", access: "token-a", error: null },
        { email: "b@example.com", access: "token-b", error: null },
      ],
      async (email) =>
        email === "b@example.com"
          ? { email, state: "already", amount: null, message: "Already claimed today" }
          : claimed(email),
    );
    expect(pass.ok).toBe(true);
    expect(pass.results.map((result) => result.state)).toEqual(["claimed", "already"]);
  });

  test("a pass with no linked accounts still answers ok over an empty list", async () => {
    const pass = await runXingchiCheckinPass([], async (email) => claimed(email));
    expect(pass.ok).toBe(true);
    expect(pass.results).toEqual([]);
  });
});
