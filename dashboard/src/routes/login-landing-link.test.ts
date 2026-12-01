import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * The sign-in card is the only way back to the public landing page: the console
 * router is scoped to `/console`, so the control is a plain anchor to `/`.
 * Losing it strands a visitor on the login page, and the anchor is behind the
 * boot probe, which no static render can resolve.
 */
const login = readFileSync(new URL("./Login.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

describe("login back-to-landing control", () => {
  test("renders an anchor to the landing page above the sign-in panel", () => {
    expect(login).toContain('className="auth-backlink" href="/"');
    expect(login).toContain('aria-label="Back to landing page"');
    expect(login).toContain('<span className="auth-backlink-text">Landing page</span>');
  });

  test("keeps the control visible on the pre-auth surface", () => {
    expect(styles).toContain(".auth-backlink {");
    expect(styles).toContain(".auth-backlink:hover {");
  });
});
