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
