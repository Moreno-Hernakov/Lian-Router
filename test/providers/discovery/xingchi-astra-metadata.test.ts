import { expect, test } from "bun:test";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import { fetchOpenAICompatibleModels } from "../../../src/providers/discovery/openai-model-discovery";

test("Xingchi Astra uses exact official metadata while honoring vendor restrictions and preserving siblings", async () => {
  const registry = createDefaultProviderRegistry();
  const discover = await registry.resolveModelDiscovery("xingchi");
  expect(discover).toBeDefined();
  let astra: Record<string, unknown> = { id: "gpt-6-astra" };
  const requests: string[] = [];
  const fetcher = Object.assign(async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return Response.json({ data: [astra, { id: "gpt-6.1-sol" }, { id: "claude-sonnet-4-6" }, { id: "gpt-6-astra-unlisted" }] });
  }, { preconnect: fetch.preconnect });
  const discoverXingchi = () => discover!({
    baseUrl: "https://api.xingchiapi.com/v1",
    credential: "synthetic-metadata-key",
    fetcher,
  });

  const bare = await discoverXingchi();
  expect(bare?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 1_050_000,
    outputLimit: 128_000,
    modalities: { input: ["text", "image"], output: ["text"] },
    reasoning: true,
    toolCall: true,
    webSearch: true,
  });

  astra = { id: "gpt-6-astra", context_length: 32_000 };
  const contextOnly = await discoverXingchi();
  expect(contextOnly?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 32_000,
    outputLimit: 32_000,
  });

  astra = { id: "gpt-6-astra", max_output_tokens: 8_192 };
  const outputOnly = await discoverXingchi();
  expect(outputOnly?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 1_050_000,
    outputLimit: 8_192,
  });
  astra = {
    id: "gpt-6-astra",
    context_length: 4_096,
    max_output_tokens: 1_024,
    input_modalities: ["text"],
    capabilities: { input: ["text"], reasoning: false, tool_call: false, web_search: false },
  };
  const explicitRestrictions = await discoverXingchi();
  expect(explicitRestrictions?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 4_096,
    outputLimit: 1_024,
    modalities: { input: ["text"], output: ["text"] },
    reasoning: false,
    toolCall: false,
    webSearch: false,
  });

  astra = {
    id: "gpt-6-astra",
    context_length: 98_304,
    max_output_tokens: 12_000,
    capabilities: { input: ["text", "image"], reasoning: true, tool_call: true },
  };
  const declared = await discoverXingchi();
  expect(declared?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 98_304,
    outputLimit: 12_000,
    modalities: { input: ["text", "image"], output: ["text"] },
    reasoning: true,
    toolCall: true,
    webSearch: true,
  });

  const unchanged = await fetchOpenAICompatibleModels({
    providerId: "xingchi",
    baseUrl: "https://api.xingchiapi.com/v1",
    fetcher,
  });
  expect(declared?.find((model) => model.modelId === "gpt-6-astra-unlisted"))
    .toEqual(unchanged?.find((model) => model.modelId === "gpt-6-astra-unlisted"));
  expect(declared?.find((model) => model.modelId === "gpt-6.1-sol"))
    .toEqual(unchanged?.find((model) => model.modelId === "gpt-6.1-sol"));
  const unchangedClaude = unchanged?.find((model) => model.modelId === "claude-sonnet-4-6");
  if (unchangedClaude === undefined) throw new Error("Synthetic Claude sibling was not discovered");
  expect(declared?.find((model) => model.modelId === "claude-sonnet-4-6"))
    .toEqual({ ...unchangedClaude, wireFamily: "messages", endpointPath: "/v1/messages" });

  astra = { id: "gpt-6-astra" };
  const byok = await fetchOpenAICompatibleModels({ providerId: "xingchi", baseUrl: "https://api.xingchiapi.com/v1", fetcher });
  expect(byok?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 1_050_000, outputLimit: 128_000,
    modalities: { input: ["text", "image"], output: ["text"] },
    reasoning: true, toolCall: true, webSearch: true,
  });
  astra = { id: "gpt-6-astra", context_length: 4_096, max_output_tokens: 1_024,
    capabilities: { input: ["text"], reasoning: false, tool_call: false, web_search: false } };
  const byokRestricted = await fetchOpenAICompatibleModels({ providerId: "xingchi", baseUrl: "https://api.xingchiapi.com/v1", fetcher });
  expect(byokRestricted?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 4_096, outputLimit: 1_024,
    modalities: { input: ["text"], output: ["text"] },
    reasoning: false, toolCall: false, webSearch: false,
  });
  astra = { id: "gpt-6-astra" };
  const openai = await fetchOpenAICompatibleModels({
    providerId: "openai",
    baseUrl: "https://api.openai.com/v1",
    fetcher,
  });
  expect(openai?.find((model) => model.modelId === "gpt-6-astra")).toMatchObject({
    contextLimit: 1_050_000,
    outputLimit: 128_000,
    reasoning: true,
    toolCall: true,
    webSearch: false,
  });
  expect(requests).toHaveLength(9);
  expect(requests.every((url) => url.endsWith("/v1/models"))).toBe(true);
});
