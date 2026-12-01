import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * The root document decides which app mounts. `/` must render the landing page:
 * a redirect into `/console/` is the regression that shipped once already, and
 * nothing else in the tree can observe that branch, because the entry module
 * runs before any component renders.
 */
const entry = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");

describe("root document entry", () => {
  test("dispatches through resolveDashboardApp for the landing page", () => {
    expect(entry).toContain("resolveDashboardApp(window.location.pathname)");
    expect(entry).toContain("mountLanding");
  });

  test("never redirects the root document into the console", () => {
    expect(entry).not.toContain('window.location.replace("/console/")');
  });
});
