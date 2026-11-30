import { describe, expect, test } from "bun:test";
import {
  antigravityWireModelId,
  getAntigravityModelWireProfile,
} from "../../../../src/providers/integrations/antigravity/antigravity-protocol";

describe("Antigravity Gemini 3.8 Flash wire IDs", () => {
  test("routes catalog variants to the exact live deployment IDs", () => {
    const variants = [
      ["gemini-3.8-flash", "gemini-3.8-flash-medium"],
      ["gemini-3.8-flash-low", "gemini-3.8-flash-low"],
      ["gemini-3.8-flash-medium", "gemini-3.8-flash-medium"],
      ["gemini-3.8-flash-high", "gemini-3.8-flash-high"],
    ] as const;

    for (const [catalogId, liveWireId] of variants) {
      const wireId = antigravityWireModelId(catalogId);
      expect(wireId).toBe(liveWireId);
      expect(getAntigravityModelWireProfile(wireId)?.maxOutputTokens).toBe(65_536);
    }
  });
});
