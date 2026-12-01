/**
 * One check-in pass over every xingchi account.
 *
 * `refreshAllAccounts` reports a failed rotation as `access: null` plus a
 * message, and the pass used to `continue` on it — so an all-failed pass
 * answered `{"ok":true,"results":[]}` and the card said "nothing to claim"
 * over a stack of dead sessions. A failure is an outcome: it belongs in
 * `results` with its state and message, and it makes `ok` false.
 *
 * Pulled out of the route so the empty-list `every()` trap is covered by a
 * test that never touches the vendor or the file store.
 */
import type { XingchiClaimResult } from "../../providers/integrations/xingchi/xingchi-session";

/** What a rotation pass says about one address. */
export interface XingchiRefreshOutcome {
  readonly email: string;
  readonly access: string | null;
  readonly error: string | null;
}

export interface XingchiCheckinPass {
  readonly ok: boolean;
  readonly results: readonly XingchiClaimResult[];
}

export async function runXingchiCheckinPass(
  outcomes: readonly XingchiRefreshOutcome[],
  claim: (email: string, access: string) => Promise<XingchiClaimResult>,
): Promise<XingchiCheckinPass> {
  const results: XingchiClaimResult[] = [];
  for (const outcome of outcomes) {
    if (outcome.access === null) {
      results.push({
        email: outcome.email,
        state: "failed",
        amount: null,
        message: outcome.error ?? "session expired — re-import the account",
      });
      continue;
    }
    // Sequential on purpose: the vendor throttles claims per account, and one
    // rejected account must not change what the next one posts.
    results.push(await claim(outcome.email, outcome.access));
  }
  return {
    ok: results.every((result) => result.state === "claimed" || result.state === "already"),
    results,
  };
}
