import { describe, expect, test } from "bun:test";
import { shareModelMaker } from "./model-maker";

describe("public share model maker labels", () => {
  test.each([
    ["gpt-6-astra", "OpenAI"],
    ["GPT-5.4", "OpenAI"],
    ["o1", "OpenAI"],
    ["o3-mini", "OpenAI"],
    ["claude-sonnet-4-6", "Anthropic"],
    ["gemini-3.5-flash", "Google"],
    ["deepseek-v4.1-flash", "DeepSeek"],
    ["deepseek-r1:free", "DeepSeek"],
    ["openai/gpt-6-astra", "OpenAI"],
    ["anthropic/claude-sonnet-4-6", "Anthropic"],
    ["google/gemini-3.5-flash", "Google"],
    ["deepseek-ai/DeepSeek-V4", "DeepSeek"],
  ] as const)("labels %s as %s without a routing provider", (modelId, maker) => {
    expect(shareModelMaker(modelId)).toBe(maker);
  });

  test.each([
    "auto", "default-model", "production-pool", "unknown", "", "ocean", "gptish",
    "router/gpt-6-astra", "openai/claude-sonnet-4-6", "google/deepseek-r1",
    "gpt-5+claude-sonnet", "gpt-5/claude-sonnet", "some-gemini-model",
    "astra", "astra-preview", "gpt-5-claude-sonnet",
  ])("keeps unknown or ambiguous %s in Other models", (modelId) => {
    expect(shareModelMaker(modelId)).toBe("Other models");
  });
});
