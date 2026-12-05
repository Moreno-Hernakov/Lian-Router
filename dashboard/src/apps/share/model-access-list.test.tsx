import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ShareAccessModel } from "../../lib/hooks/share-data";
import { ModelAccessList } from "./page";

const model = (id: string, providerId: string, modelId: string, outputLimit = 50_000): ShareAccessModel => ({
  id, providerId, modelId, wireFamily: "chat", contextLimit: 1_000_000, outputLimit,
  reasoning: true, toolCall: true, vision: false, webSearch: false, source: "builtin",
});
const models = [
  model("cbcn/deepseek-v4.1-flash", "cbcn", "deepseek-v4.1-flash"),
  model("workbuddy/deepseek-v4.1-flash", "workbuddy", "deepseek-v4.1-flash", 384_000),
  model("xingchi/gpt-6-astra", "xingchi", "gpt-6-astra"),
  model("xingchi/claude-sonnet-4-6", "xingchi", "claude-sonnet-4-6"),
  model("workbuddy/gemini-3.5-flash", "workbuddy", "gemini-3.5-flash"),
  model("openai/custom-pool", "openai", "custom-pool"),
];
const renderList = (grouped: boolean) => renderToStaticMarkup(createElement(ModelAccessList, { models, grouped, copied: null, onCopy: () => undefined }));

describe("public share model cards", () => {
  test("groups route variants under one model-maker heading without upstream labels", () => {
    const markup = renderList(true);
    for (const maker of ["DeepSeek", "OpenAI", "Anthropic", "Google", "Other models"]) {
      expect(markup.split(`class="share-models-group-name">${maker}</p>`)).toHaveLength(2);
    }
    expect(markup).not.toContain('class="share-model-provider"');
    expect(markup).not.toContain(">cbcn<");
    expect(markup).not.toContain(">workbuddy<");
    expect(markup).not.toContain(">xingchi<");
  });

  test("retains every route and its own limits in grouped cards", () => {
    const markup = renderList(true);
    expect(markup.match(/class="share-model-card"/g)).toHaveLength(models.length);
    expect(markup.match(/>deepseek-v4.1-flash<\/code>/g)).toHaveLength(2);
    expect(markup).toContain("50k out");
    expect(markup).toContain("384k out");
    for (const entry of models) expect(markup).toContain(`aria-label="Copy ${entry.id}"`);
  });

  test("raw cards keep existing provider labels and exact copy identities", () => {
    const markup = renderList(false);
    expect(markup).not.toContain('class="share-models-group-name"');
    for (const entry of models) {
      expect(markup).toContain(`title="${entry.id}"`);
      expect(markup).toContain(`aria-label="Copy ${entry.id}"`);
      expect(markup).toContain(`class="share-model-provider">${entry.providerId}</span>`);
    }
  });
  test("the supplied CBCN and WorkBuddy fixture has one DeepSeek heading and exactly two route cards", () => {
    const fixture = models.slice(0, 2);
    const markup = renderToStaticMarkup(createElement(ModelAccessList, { models: fixture, grouped: true, copied: null, onCopy: () => undefined }));
    expect(markup.match(/class="share-models-group-name"/g)).toHaveLength(1);
    expect(markup).toContain('class="share-models-group-name">DeepSeek</p>');
    expect(markup.match(/class="share-model-card"/g)).toHaveLength(2);
    expect(markup).toContain("50k out");
    expect(markup).toContain("384k out");
    expect(markup).not.toContain("Bundled");
    expect(markup).not.toContain('class="share-model-provider"');
    expect(markup).toContain('aria-label="Copy cbcn/deepseek-v4.1-flash"');
    expect(markup).toContain('aria-label="Copy workbuddy/deepseek-v4.1-flash"');
  });
});
