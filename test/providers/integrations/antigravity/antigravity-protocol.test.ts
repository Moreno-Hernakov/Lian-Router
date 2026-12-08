import { describe, expect, test } from "bun:test";
import {
  antigravityWireModelId,
  discoverAntigravityModels,
  getAntigravityModelWireProfile,
} from "../../../../src/providers/integrations/antigravity/antigravity-protocol";
import { ANTIGRAVITY_MODELS } from "../../../../src/providers/integrations/antigravity/antigravity";

const ENABLED_ROSTER = {
  "gemini-4-neon-medium": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true, supportsImages: true },
  "gemini-4-neon-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-carbon-medium": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-medium": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "claude-opus-5-5-medium": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true, supportsImages: true },
  "claude-sonnet-5-5-medium": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true, supportsImages: true },
  "gemini-4-hydrogen-low": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-xhigh": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-tiered-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-tiered-xhigh": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-hydrogen-sonar": { maxTokens: 1_048_576, maxOutputTokens: 65_536, supportsThinking: true },
  "gemini-4-carbon-low": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-carbon-high": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-neon-low": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "gemini-4-neon-xhigh": { maxTokens: 1_048_576, maxOutputTokens: 262_144, supportsThinking: true },
  "claude-opus-5-5-low": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true },
  "claude-opus-5-5-high": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true },
  "claude-sonnet-5-5-low": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true },
  "claude-sonnet-5-5-high": { maxTokens: 250_000, maxOutputTokens: 64_000, supportsThinking: true },
  // Visible to the account, not callable on this plan. Discovery must drop them.
  "gemini-4-argon-medium": { maxTokens: 1_048_576, maxOutputTokens: 262_144 },
  "gemini-3.8-flash-medium": { maxTokens: 1_048_576, maxOutputTokens: 65_536 },
  "gpt-oss-120b-medium": { maxTokens: 131_072, maxOutputTokens: 32_768 },
  "tab_flash_lite_preview": {},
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
  test("publishes only the curated roster, dropping deployments the plan cannot call", async () => {
    const models = await discover({
      ...ENABLED_ROSTER,
      "gemini-4-argon-disabled": { disabled: true },
      "gemini-4-neon-disabled": { disabled: true },
      "internal-model": { isInternal: true },
      "malformed-model": null,
    });
    expect(models?.map((model) => model.modelId).sort()).toEqual([
      "claude-opus-5-5-high",
      "claude-opus-5-5-low",
      "claude-opus-5-5-medium",
      "claude-sonnet-5-5-high",
      "claude-sonnet-5-5-low",
      "claude-sonnet-5-5-medium",
      "gemini-4-carbon-high",
      "gemini-4-carbon-low",
      "gemini-4-carbon-medium",
      "gemini-4-hydrogen-high",
      "gemini-4-hydrogen-low",
      "gemini-4-hydrogen-medium",
      "gemini-4-hydrogen-sonar",
      "gemini-4-hydrogen-tiered-high",
      "gemini-4-hydrogen-tiered-xhigh",
      "gemini-4-hydrogen-xhigh",
      "gemini-4-neon-high",
      "gemini-4-neon-low",
      "gemini-4-neon-medium",
      "gemini-4-neon-xhigh",
    ]);
    for (const model of models ?? []) {
      expect(model.wireFamily).toBe("chat");
      expect(model.endpointPath).toBe("/v1internal:generateContent");
    }
  });

  test("retains live limits and capability flags from discovery", async () => {
    const models = await discover(ENABLED_ROSTER);
    const byId = new Map(models?.map((model) => [model.modelId, model]));
    expect(byId.get("gemini-4-hydrogen-medium")).toMatchObject({
      contextLimit: 1_048_576,
      outputLimit: 262_144,
      reasoning: true,
    });
    expect(byId.get("claude-sonnet-5-5-medium")).toMatchObject({
      contextLimit: 250_000,
      outputLimit: 64_000,
      modalities: { input: ["text", "image"], output: ["text"] },
    });
  });

  test("does not re-publish family aliases for curated deployments", async () => {
    const models = await discover(ENABLED_ROSTER);
    const ids = models?.map((model) => model.modelId) ?? [];
    // Aliases still resolve at dispatch time, but they are not extra rows.
    expect(ids).not.toContain("gemini-4-hydrogen");
    expect(ids).not.toContain("claude-opus-4-6");
    for (const id of ids) expect(Object.hasOwn(ENABLED_ROSTER, id)).toBe(true);
  });

  test("an account that serves only uncurated deployments publishes nothing", async () => {
    const models = await discover({ "gemini-3.8-flash-medium": ENABLED_ROSTER["gemini-3.8-flash-medium"] });
    expect(models?.map((model) => model.modelId)).toEqual([]);
  });

  test("static fallback is exactly the curated roster with matching limits", () => {
    const ids = ANTIGRAVITY_MODELS.map((model) => model.modelId);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([
      "claude-opus-5-5-high",
      "claude-opus-5-5-low",
      "claude-opus-5-5-medium",
      "claude-sonnet-5-5-high",
      "claude-sonnet-5-5-low",
      "claude-sonnet-5-5-medium",
      "gemini-4-carbon-high",
      "gemini-4-carbon-low",
      "gemini-4-carbon-medium",
      "gemini-4-hydrogen-high",
      "gemini-4-hydrogen-low",
      "gemini-4-hydrogen-medium",
      "gemini-4-hydrogen-sonar",
      "gemini-4-hydrogen-tiered-high",
      "gemini-4-hydrogen-tiered-xhigh",
      "gemini-4-hydrogen-xhigh",
      "gemini-4-neon-high",
      "gemini-4-neon-low",
      "gemini-4-neon-medium",
      "gemini-4-neon-xhigh",
    ]);
    for (const model of ANTIGRAVITY_MODELS) {
      const live = ENABLED_ROSTER[model.modelId as keyof typeof ENABLED_ROSTER];
      if ("maxTokens" in live) expect(model.contextLimit).toBe(live.maxTokens);
      if ("maxOutputTokens" in live) expect(model.outputLimit).toBe(live.maxOutputTokens);
    }
  });
});
