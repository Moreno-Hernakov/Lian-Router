import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  showsXingchiBrowserActions,
  XingchiBrowserActions,
} from "./xingchi-browser-actions";
import type { XingchiKeyCreationCapability } from "../../../../src/console/quota/xingchi-key-creation-contracts";

type CapabilitySlice = Pick<XingchiKeyCreationCapability, "browserAvailable" | "localOnly">;

/** What the shared capability cache still holds after visiting the xingchi page. */
const WARM_CAPABILITY: CapabilitySlice = {
  browserAvailable: true,
  localOnly: true,
};

const NOOP = () => undefined;

function renderActions(providerId: string, capability: CapabilitySlice | undefined): string {
  return renderToStaticMarkup(
    createElement(XingchiBrowserActions, {
      providerId,
      capability,
      disabled: false,
      onLogin: NOOP,
      onRegister: NOOP,
    }),
  );
}

describe("xingchi browser action gate", () => {
  test("renders for the xingchi provider when the capability is available", () => {
    expect(showsXingchiBrowserActions("xingchi", WARM_CAPABILITY)).toBe(true);
    expect(showsXingchiBrowserActions("Xingchi", WARM_CAPABILITY)).toBe(true);
    expect(showsXingchiBrowserActions("  xingchi  ", WARM_CAPABILITY)).toBe(true);

    const html = renderActions("xingchi", WARM_CAPABILITY);
    expect(html).toContain("Login with browser");
    expect(html).toContain("Register Account");
  });

  test("the login button points at the local Chrome window", () => {
    const html = renderActions("xingchi", WARM_CAPABILITY);
    expect(html).toContain("Open a visible Chrome window");
  });

  test("never renders for another provider, even with a warm capability cache", () => {
    // The capability query key is provider-independent, so `data` outlives the
    // `enabled: false` flip after leaving the xingchi page. That is the leak:
    // the buttons must not come back on an unrelated provider page.
    for (const providerId of ["openai", "anthropic", "grok", "autoclaw", "antigravity", ""]) {
      expect(showsXingchiBrowserActions(providerId, WARM_CAPABILITY)).toBe(false);

      const html = renderActions(providerId, WARM_CAPABILITY);
      expect(html).not.toContain("Login with browser");
      expect(html).not.toContain("Register Account");
    }
  });

  test("hides when the capability is missing or incomplete", () => {
    expect(showsXingchiBrowserActions("xingchi", undefined)).toBe(false);
    expect(showsXingchiBrowserActions("xingchi", { browserAvailable: false, localOnly: true })).toBe(false);
    // A non-local capability cannot open a browser this build can drive.
    expect(
      showsXingchiBrowserActions("xingchi", { browserAvailable: true, localOnly: false as true }),
    ).toBe(false);

    expect(renderActions("xingchi", undefined)).not.toContain("Login with browser");
    expect(renderActions("xingchi", undefined)).not.toContain("Register Account");
  });
});
