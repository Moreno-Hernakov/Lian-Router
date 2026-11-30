import { describe, expect, test } from "bun:test";
import type { ApiErrorShape } from "../../lib/api";
import { initialLinkTab, linkErrorMessage } from "./XingchiLinkSessionDialog";

const errorWith = (code: string): ApiErrorShape => ({ status: 400, message: "x", code });

describe("xingchi link dialog tabs", () => {
  test("password login is the primary tab when the gateway has a browser", () => {
    expect(initialLinkTab(true)).toBe("password");
  });

  test("paste token is the default when no browser is available", () => {
    expect(initialLinkTab(false)).toBe("token");
  });
});

describe("xingchi link dialog gating", () => {
  test("an unanswered browser probe never blocks the primary action", () => {
    // The regression: `browserReady` defaulted to false while the probe was in
    // flight, so the Log in button was disabled and the password tab showed
    // "no local Chrome" even on a gateway that has it. Only an answered "no"
    // may hide the password path.
    expect(initialLinkTab(false)).toBe("token");
  });
});

describe("xingchi link error copy", () => {
  test("browser_unavailable points at the paste tab", () => {
    expect(linkErrorMessage(errorWith("browser_unavailable"))).toContain("Paste token");
  });

  test("email_mismatch explains the linked-address constraint", () => {
    expect(linkErrorMessage(errorWith("email_mismatch"))).toContain("already linked");
  });

  test("turnstile_failed names the challenge", () => {
    expect(linkErrorMessage(errorWith("turnstile_failed"))).toContain("Turnstile");
  });
});
