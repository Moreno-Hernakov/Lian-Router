import snapshot from "./model-intelligence-snapshot.json";

const scores: Readonly<Record<string, number>> = snapshot.scores;
const makerNamespaces: Readonly<Record<string, true>> = { openai: true, anthropic: true, google: true, deepseek: true, "deepseek-ai": true, xai: true, "x-ai": true, xiaomi: true, zai: true, "z-ai": true, "zai-org": true, moonshotai: true, minimax: true, minimaxai: true, qwen: true, mistralai: true, nvidia: true, stepfun: true, "stepfun-ai": true, tencent: true, upstage: true, nousresearch: true };
const providerAliases: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  autoclaw: { "zai_glm-5.3-flash": "glm-5.3-flash", "zaicoding_glm-5.3": "glm-5.3" },
};

/** Antigravity effort deployments display their base model's reference score. */
export function modelIntelligence(modelId: string, providerId?: string): number | null {
  let normalized = modelId.trim().toLowerCase();
  if (Object.hasOwn(scores, normalized)) return scores[normalized]!;
  if ((providerId === "cline" && normalized.startsWith("cline-free/")) || (providerId === "clinepass" && normalized.startsWith("cline-pass/"))) normalized = normalized.slice(normalized.indexOf("/") + 1);
  const parts = normalized.split("/");
  if (parts.length > 2 || (parts.length === 2 && !Object.hasOwn(makerNamespaces, parts[0]!))) return null;
  let id = parts.at(-1)!;
  if (providerId === "antigravity" && /^(?:claude-(?:opus|sonnet)-5-5|gemini-4-(?:carbon|hydrogen|neon))-(?:low|medium|high|xhigh|tiered-high|tiered-xhigh|sonar)$/.test(id)) {
    id = id.replace(/-(?:tiered-high|tiered-xhigh|low|medium|high|xhigh|sonar)$/, "");
  }
  if (providerId === "opencodeft" && id.endsWith("-free")) id = id.slice(0, -5);
  const aliases = providerId && Object.hasOwn(providerAliases, providerId) ? providerAliases[providerId] : undefined;
  if (aliases && Object.hasOwn(aliases, id)) id = aliases[id]!;
  return Object.hasOwn(scores, id) ? scores[id]! : null;
}

export const MODEL_INTELLIGENCE_SOURCE = `OMP intelligence snapshot · ${snapshot.capturedAt}; reference score, not a benchmark of this provider`;
