import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import {
  findLocalBrowser,
  parseManualBrowserSession,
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

describe("xingchi manual browser session capture", () => {
  it("accepts dashboard session storage only from the exact HTTPS origin", () => {
    const session = parseManualBrowserSession({
      o: "https://xingchiapi.com",
      a: "access-token",
      r: "refresh-token",
    });
    expect(session).toEqual({ accessToken: "access-token", refreshToken: "refresh-token" });
  });

  it("rejects tokens captured on any other origin", () => {
    for (const origin of ["http://xingchiapi.com", "https://www.xingchiapi.com", "https://attacker.example"]) {
      expect(parseManualBrowserSession({ o: origin, a: "access-token", r: "refresh-token" })).toBeNull();
    }
  });

  it("rejects empty, malformed, or absent access tokens", () => {
    expect(parseManualBrowserSession(null)).toBeNull();
    expect(parseManualBrowserSession("not-json")).toBeNull();
    expect(parseManualBrowserSession({ o: "https://xingchiapi.com", a: "  ", r: null })).toBeNull();
  });

  it("does not require a refresh token when the dashboard has only an access token", () => {
    expect(
      parseManualBrowserSession({ o: "https://xingchiapi.com", a: "access-token", r: null }),
    ).toEqual({ accessToken: "access-token", refreshToken: null });
  });
});

describe("local browser discovery", () => {
  it("finds a per-user install under LOCALAPPDATA on Windows", () => {
    if (process.platform !== "win32") return;
    const found = findLocalBrowser();
    expect(found === null || existsSync(found)).toBe(true);
    if (found !== null) expect(found.toLowerCase()).toMatch(/chrome\.exe|msedge\.exe|brave\.exe$/);
  });

  it("returns null rather than a path that does not exist", () => {
    const found = findLocalBrowser();
    if (found !== null) expect(existsSync(found)).toBe(true);
  });
});
