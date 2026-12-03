import { expect, test } from "bun:test";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import { parseProviderId } from "../../../src/providers/provider-registry";
import { resolveProbeAdapter } from "../../../src/providers/discovery/probe-phases";
import type { CanonicalRequest } from "../../../src/transport/canonical-model";
import type { FetchLike } from "../../../src/providers/quota/quota-contracts";

test("legacy Xingchi resolves a real shared adapter and credential-scoped model discovery", async () => {
  const registry = createDefaultProviderRegistry();
  const adapter = await registry.resolve("xingchi");
  expect(String(adapter?.provider_id)).toBe("xingchi");

  const requests: Array<{ url: string; authorization: string | null }> = [];
  const fetcher = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
    return Response.json({ object: "list", data: [{ id: "gpt-4o" }, { id: "claude-3-sonnet" }] });
  }, { preconnect: fetch.preconnect }) satisfies FetchLike;
  const discover = await registry.resolveModelDiscovery("xingchi");
  expect(discover).toBeDefined();
  const models = await discover!({ baseUrl: "https://api.xingchiapi.com/v1", credential: "synthetic-key-only", fetcher });
  expect(requests).toEqual([{ url: "https://api.xingchiapi.com/v1/models", authorization: "Bearer synthetic-key-only" }]);
  expect(models?.map((model) => [model.modelId, model.wireFamily, model.endpointPath])).toEqual([
    ["claude-3-sonnet", "messages", "/v1/messages"],
    ["gpt-4o", "chat", "/v1/chat/completions"],
  ]);
});


test("probe and runtime use the same registered adapter and selected API key", async () => {
  const registry=createDefaultProviderRegistry();
  const runtime=await registry.resolve("xingchi");
  const probe=await resolveProbeAdapter({providerRegistry:registry,providerId:"xingchi",providerWireRow:{baseUrl:null,wireFamilyDefault:"chat",compatibilityProfile:null,requiresAccount:true}});
  expect(probe?.provider_id).toBe(runtime?.provider_id);expect(runtime).toBeDefined();
  const providerId=parseProviderId("xingchi");
  const request:CanonicalRequest={model:"gpt-6.1-sol",system:[],messages:[{role:"user",content:[{kind:"text",text:"synthetic test only"}]}],tools:[],generation_controls:{},stream:false,source_surface:"chat"};
  const calls:Array<{url:string;auth:string|null;model:unknown}>=[];
  for(const wire of ["chat","responses","messages"] as const){
    const outbound=async(input:RequestInfo|URL,init?:RequestInit)=>{
      const body=JSON.parse(String(init?.body)) as Record<string,unknown>;calls.push({url:String(input),auth:new Headers(init?.headers).get("authorization"),model:body.model});
      const payload=wire==="messages"?{id:"msg_test",type:"message",role:"assistant",model:"gpt-6.1-sol",content:[{type:"text",text:"ok"}],stop_reason:"end_turn",usage:{input_tokens:1,output_tokens:1}}:wire==="responses"?{id:"resp_test",status:"completed",output:[],usage:{input_tokens:1,output_tokens:1}}:{id:"chat_test",choices:[{message:{role:"assistant",content:"ok"},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:1}};
      return Response.json(payload);
    };
    for await(const _event of runtime!.dispatch({...request,source_surface:wire==="messages"?"messages":wire==="responses"?"responses":"chat"},{provider_id:providerId,model_id:"gpt-6.1-sol",wire_family:wire,endpoint_path:wire==="chat"?"/v1/chat/completions":wire==="responses"?"/v1/responses":"/v1/messages",capabilities:{}},{credential:{provider_id:providerId,account_id:"selected-synthetic-account",credential_kind:"api_key",secret:new TextEncoder().encode("synthetic-selected-key")},deadline:Date.now()+10000,abort_signal:new AbortController().signal,outbound_fetch:outbound})){void _event;}
  }
  expect(calls).toEqual([
    {url:"https://api.xingchiapi.com/v1/chat/completions",auth:"Bearer synthetic-selected-key",model:"gpt-6.1-sol"},
    {url:"https://api.xingchiapi.com/v1/responses",auth:"Bearer synthetic-selected-key",model:"gpt-6.1-sol"},
    {url:"https://api.xingchiapi.com/v1/messages",auth:"Bearer synthetic-selected-key",model:"gpt-6.1-sol"},
  ]);
});
