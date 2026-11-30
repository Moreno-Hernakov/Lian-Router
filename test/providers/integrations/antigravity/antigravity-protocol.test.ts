import { describe, expect, test } from "bun:test";
import {
  antigravityWireModelId,
  discoverAntigravityModels,
  getAntigravityModelWireProfile,
} from "../../../../src/providers/integrations/antigravity/antigravity-protocol";
import { ANTIGRAVITY_MODELS } from "../../../../src/providers/integrations/antigravity/antigravity";

const ENABLED_ROSTER = {
  "gemini-3.8-flash-high": { maxTokens: 1_048_576, maxOutputTokens: 65_536, supportsThinking: true, supportsImages: true },
  "gemini-3.8-flash-tiered": { maxTokens: 1_048_576, maxOutputTokens: 65_536, supportsThinking: true },
  tab_jump_flash_lite_preview: {},
  "gemini-4-hydrogen-low": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true, supportsImages: true },
  "gemini-3-flash": {},
  "claude-sonnet-4-6": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsImages: true },
  "gemini-3.5-flash-lite": {},
  "gemini-4-hydrogen-medium": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-3.8-flash-low": { maxTokens: 1_048_576, maxOutputTokens: 65_536 },
  "gemini-2.5-flash-thinking": {},
  "gemini-4-hydrogen-tiered-xhigh": { maxTokens: 1_048_576, maxOutputTokens: 262_144 },
  "gemini-3.1-flash-lite": {},
  "gemini-4-hydrogen-sonar": { maxTokens: 1_048_576, maxOutputTokens: 65_536 },
  "gemini-2.5-flash-lite": {},
  "gemini-3.8-flash-medium": { maxTokens: 1_048_576, maxOutputTokens: 65_536 },
  "gemini-4-hydrogen-tiered-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144 },
  "gemini-2.5-flash": {},
  "gemini-4-hydrogen-xhigh": { maxTokens: 1_048_576, maxOutputTokens: 262_144 },
  "gemini-3.1-flash-image": { maxTokens: 65_536, maxOutputTokens: 65_536, supportsImages: true },
  "gpt-oss-120b-medium": { maxTokens: 131_072, maxOutputTokens: 32_768, supportsImages: false },
  tab_flash_lite_preview: {},
  "claude-opus-4-6-thinking": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true },
  "gemini-4-hydrogen-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144 },
};

async function discover(models: Record<string, unknown>) {
  return discoverAntigravityModels("test-access-token", {
    fetcher: (async () => Response.json({ models })) as unknown as typeof fetch,
  });
}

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

describe("Antigravity live model catalog", () => {
  test("preserves deployments and adds only aliases whose targets are live", async () => {
    const models = await discover({
      ...ENABLED_ROSTER,
      "gemini-4-argon-disabled": { disabled: true },
      "gemini-4-carbon-disabled": { disabled: true },
      "gemini-4-neon-disabled": { disabled: true },
      "internal-model": { isInternal: true },
      "malformed-model": null,
    });
    const aliases = ["claude-opus-4-6", "gemini-3.8-flash", "gemini-4-hydrogen", "gpt-oss-120b"]
      .filter((alias) => Object.hasOwn(ENABLED_ROSTER, antigravityWireModelId(alias)));
    expect(models?.map((model) => model.modelId).sort()).toEqual(
      [...Object.keys(ENABLED_ROSTER), ...aliases].sort(),
    );
    for (const model of models ?? []) {
      expect(Object.hasOwn(ENABLED_ROSTER, antigravityWireModelId(model.modelId))).toBe(true);
      expect(model.wireFamily).toBe("chat");
      expect(model.endpointPath).toBe("/v1internal:generateContent");
    }
  });

  test("retains live limits and distinguishes image input from output", async () => {
    const models = await discover(ENABLED_ROSTER);
    const byId = new Map(models?.map((model) => [model.modelId, model]));
    expect(byId.get("gemini-4-hydrogen-low")).toMatchObject({ contextLimit: 1_048_576, outputLimit: 262_144, reasoning: true });
    expect(byId.get("claude-sonnet-4-6")).toMatchObject({ contextLimit: 250_000, outputLimit: 64_000 });
    expect(byId.get("gemini-3.8-flash-high")).toMatchObject({ contextLimit: 1_048_576, outputLimit: 65_536 });
    expect(byId.get("gemini-3.1-flash-image")).toMatchObject({
      contextLimit: 65_536,
      outputLimit: 65_536,
      modalities: { input: ["text", "image"], output: ["text"] },
    });
    expect(byId.get("gpt-oss-120b-medium")).toMatchObject({
      contextLimit: 131_072,
      outputLimit: 32_768,
      modalities: { input: ["text"], output: ["text"] },
    });
    expect(byId.get("tab_flash_lite_preview")?.modalities?.input).toEqual(["text"]);
  });

  test("does not manufacture a family default when only another effort is enabled", async () => {
    const models = await discover({ "gemini-4-hydrogen-low": ENABLED_ROSTER["gemini-4-hydrogen-low"] });
    expect(models?.map((model) => model.modelId)).toEqual(["gemini-4-hydrogen-low"]);
  });

  test("fallback entries all route to enabled deployments with known limits", () => {
    expect(new Set(ANTIGRAVITY_MODELS.map((model) => model.modelId)).size).toBe(ANTIGRAVITY_MODELS.length);
    const wireIds = new Set(ANTIGRAVITY_MODELS.map((model) => antigravityWireModelId(model.modelId)));
    expect([...wireIds].sort()).toEqual(Object.keys(ENABLED_ROSTER).sort());
    for (const model of ANTIGRAVITY_MODELS) {
      const live = ENABLED_ROSTER[antigravityWireModelId(model.modelId) as keyof typeof ENABLED_ROSTER];
      if ("maxTokens" in live) expect(model.contextLimit).toBe(live.maxTokens);
      if ("maxOutputTokens" in live) expect(model.outputLimit).toBe(live.maxOutputTokens);
    }
  });
});
