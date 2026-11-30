import { describe, expect, it } from "bun:test";
import {
  stepFailure,
  type XingchiBrowserErrorCode,
  type XingchiLoginStep,
} from "../../../src/providers/integrations/xingchi/xingchi-browser-login";

/**
 * Every step a timed-out login can die in must map to its own code and name
 * itself, so the dialog stops reporting one opaque "90 seconds" for five very
 * different failures.
 */
const CASES: ReadonlyArray<readonly [XingchiLoginStep, XingchiBrowserErrorCode]> = [
  ["launch", "timeout"],
  ["page_load", "timeout"],
  ["turnstile", "turnstile_failed"],
  ["submit", "timeout"],
  ["capture", "timeout"],
];

describe("xingchi browser login step failures", () => {
  for (const [step, code] of CASES) {
    it(`maps ${step} to ${code} and names the step`, () => {
      const failure = stepFailure(step, "the step ran out of time");
      expect(failure.ok).toBe(false);
      expect(failure.step).toBe(step);
      expect(failure.code).toBe(code);
      expect(failure.error.startsWith(`${step}:`)).toBe(true);
      expect(failure.error).toContain("the step ran out of time");
    });
  }
});
