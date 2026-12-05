export type ShareModelMaker = "OpenAI" | "Anthropic" | "Google" | "DeepSeek" | "Other models";

const MAKER_NAMESPACES: Readonly<Record<string, ShareModelMaker>> = {
  openai: "OpenAI", anthropic: "Anthropic", google: "Google", deepseek: "DeepSeek", "deepseek-ai": "DeepSeek",
};

/** Display classification only: never infer a maker from the routed provider. */
export function shareModelMaker(modelId: string): ShareModelMaker {
  const parts = modelId.trim().toLowerCase().split("/");
  if (parts.length > 2 || (parts.length === 2 && !MAKER_NAMESPACES[parts[0]!])) return "Other models";
  const name = parts.at(-1)!;
  if (!/^[a-z0-9]+(?:[-._:][a-z0-9]+)*$/.test(name)) return "Other models";
  const makers: ShareModelMaker[] = [];
  if (/(?:^|[-._:])gpt(?:$|[-._:])/.test(name) || /^o\d+(?:$|[-._:])/.test(name)) makers.push("OpenAI");
  if (/(?:^|[-._:])claude(?:$|[-._:])/.test(name)) makers.push("Anthropic");
  if (/(?:^|[-._:])gemini(?:$|[-._:])/.test(name)) makers.push("Google");
  if (/(?:^|[-._:])deepseek(?:$|[-._:])/.test(name)) makers.push("DeepSeek");
  if (makers.length !== 1 || !/^(?:gpt|o\d+|claude|gemini|deepseek)(?:$|[-._:])/.test(name)) return "Other models";
  const maker = makers[0]!;
  return parts.length === 2 && MAKER_NAMESPACES[parts[0]!] !== maker ? "Other models" : maker;
}
