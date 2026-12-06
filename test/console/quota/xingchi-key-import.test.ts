import { expect, test } from "bun:test";
import { ConsoleDomainError } from "../../../src/console/shared/errors";
import { createXingchiKeyCreationRoutes, type XingchiKeyCreationDependencies } from "../../../src/console/quota/xingchi-key-creation";
import type { XingchiKeyImportResponse } from "../../../src/console/quota/xingchi-key-creation-contracts";

const owner={id:"session",tenantId:"tenant-a",scopes:["dashboard:write"] as const,admissionIdentity:"user-a"};
const vendorSession={id:"vendor-session-a",email:"owner@example.test",status:"connected" as const,connectedAt:new Date().toISOString()};
const rawSecret="sk-synthetic-full-existing-api-key-123456";
function harness(pages: readonly unknown[], options: { readonly allowed?: boolean; readonly auditFails?: boolean; readonly providerBaseUrl?: string; readonly providerEnabled?:boolean; readonly missingProvider?:boolean; readonly invalidate?:()=>Promise<number>; readonly syncModels?:()=>Promise<{synced:number}>; readonly create?: (input:{secret:string;vendorSessionId?:string|null|undefined;label?:string|undefined})=>Promise<unknown> } = {}) {
  const calls: Array<{method:string;url:string}> = [];
  const imported: Array<{secret:string;vendorSessionId?:string|null|undefined;label?:string|undefined}> = [];
  const audits: Array<Record<string,unknown>>=[];
  let pageIndex=0;
  const fetcher=Object.assign(async(input:Parameters<typeof fetch>[0],init?:Parameters<typeof fetch>[1])=>{
    const method=init?.method??"GET"; const url=String(input); calls.push({method,url});
    pageIndex++;
    return Response.json(pages[pageIndex-1]??{code:0,data:{items:[],pages:pageIndex}});
  },{preconnect:fetch.preconnect});
  const deps: XingchiKeyCreationDependencies={
    accessResolver:()=>owner,
    resolvePeerAddress:()=>"127.0.0.1",
    browserAvailable:true,
    fetcher,
    snapshotInvalidator:{invalidate:options.invalidate??(async()=>1)},
    ...(options.syncModels === undefined ? {} : { syncProviderModels: async()=>options.syncModels!() }),
    auditRecorder:{record:async(entry)=>{audits.push(entry as unknown as Record<string,unknown>);if(options.auditFails)throw new Error("synthetic audit unavailable");}},
    vendorSessions:{reconnect:async()=>null,delete:async()=>false,save:async()=>vendorSession,list:async()=>options.allowed===false?[]:[vendorSession],tokens:async()=>[],usableToken:async(_tenant,id)=>options.allowed===false||id!==vendorSession.id?null:{id,email:vendorSession.email,access:"synthetic-session-token",refresh:"",expiresAt:null}},
    providerCatalog:{get:async()=>options.missingProvider?undefined:({providerId:"xingchi",tenantId:"tenant-a",enabled:options.providerEnabled??true,isBuiltIn:true,requiresAccount:true,supportsModelDiscovery:true,...(options.providerBaseUrl===undefined?{}:{baseUrl:options.providerBaseUrl})})},
    providerAccounts:{createAccount:async(_tenant,_provider,input)=>{const value={secret:input.secret,vendorSessionId:input.vendorSessionId,label:input.label};if(options.create)await options.create(value);imported.push(value);return {id:"local-account-a"} as never;}},
  };
  return {app:createXingchiKeyCreationRoutes(deps),calls,imported,audits};
}
function request(sessionId:string, body?:string) {
  return new Request(`http://localhost/quota/xingchi-vendor-sessions/${sessionId}/import-keys`,{method:"POST",headers:{"content-type":"application/json"},body:body ?? ""});
}

test("imports only unmasked full secrets through encrypted-account boundary and never returns secret",async()=>{
  const h=harness([{code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}}]);
  const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));const dto=await response.text();
  expect(response.status).toBe(200);expect(dto).not.toContain(rawSecret);expect(dto).toContain('"status":"imported"');
  expect(h.imported).toEqual([{secret:rawSecret,vendorSessionId:vendorSession.id,label:"Existing"}]);expect(h.calls.map(call=>call.method)).toEqual(["GET"]);
});
test("masked and missing secret values are unavailable and never persisted",async()=>{
  const h=harness([{code:0,data:{items:[{id:1,name:"Masked",key:"sk-****-masked"},{id:2,name:"Missing"}],pages:1}}]);
  const dto=await(await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})))).json() as XingchiKeyImportResponse;
  expect(dto).toMatchObject({imported:0,unavailable:1,failed:0});expect(dto.results).toEqual([{name:"Masked",status:"unavailable"}]);expect(h.imported).toHaveLength(0);
});
test("dedup conflicts and per-key failures produce partial safe results",async()=>{
  const page={code:0,data:{items:[{id:1,name:"Duplicate",key:rawSecret},{id:2,name:"Broken",key:"sk-synthetic-another-existing-secret-123"}],pages:1}};
  const h=harness([page,page],{create:async({label})=>{if(label==="Duplicate")throw new ConsoleDomainError("provider_account_duplicate",409,"duplicate");throw new Error("storage unavailable");}});
  const dto=await(await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","2"]})))).json() as XingchiKeyImportResponse;
  expect(dto).toMatchObject({imported:0,duplicates:1,unavailable:0,failed:1});expect(JSON.stringify(dto)).not.toContain(rawSecret);
});
test("follows bounded pages, rejects repeated pages before importing, and rejects foreign session",async()=>{
  const listPage={code:0,data:{items:[{id:1,name:"First",key:rawSecret}],page:1,pages:2}};
  const secondPage={code:0,data:{items:[{id:2,name:"Second",key:"sk-synthetic-second-existing-secret-123"}],page:2,pages:2}};
  const h=harness([listPage,secondPage,listPage,secondPage]);
  const dto=await(await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","2"]})))).json() as XingchiKeyImportResponse;expect(dto.imported).toBe(2);expect(h.calls).toHaveLength(2);
  const repeatedPage={code:0,data:{items:[{id:1,name:"First",key:rawSecret}],pages:2}};
  const repeated=harness([repeatedPage,repeatedPage]);
  expect((await repeated.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})))).status).toBe(502);expect(repeated.imported).toHaveLength(0);
  const foreign=harness([],{allowed:false});expect((await foreign.app.handle(request("foreign-id",JSON.stringify({keyIds:["1"]})))).status).toBe(404);expect(foreign.calls).toHaveLength(0);
});
test("rejects nonempty import request shapes without vendor access",async()=>{
  const h=harness([]);
  for(const body of [JSON.stringify({delete:true}),"{}","[]","null"]){expect((await h.app.handle(request(vendorSession.id,body))).status).toBe(400);}expect(h.calls).toHaveLength(0);
});

test("exact full page followed by empty terminal page imports all rows",async()=>{
  const rows=Array.from({length:100},(_,i)=>({id:i+1,name:`Key ${i+1}`,key:`sk-synthetic-existing-key-value-${i+1}`}));
  const h=harness([{code:0,data:{items:rows}},{code:0,data:{items:[]}},{code:0,data:{items:rows}},{code:0,data:{items:[]}}]);
  const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:rows.map(row=>String(row.id))})));const dto=await response.json() as XingchiKeyImportResponse;
  expect(response.status).toBe(200);expect(dto.imported).toBe(100);expect(h.calls).toHaveLength(2);
});
test("same-session overlapping import is rejected and lock clears after completion",async()=>{
  const gate=Promise.withResolvers<void>();const entered=Promise.withResolvers<void>();
  const h=harness([{code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}},{code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}}],{create:async()=>{entered.resolve();await gate.promise;}});
  const first=h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));await entered.promise;
  expect((await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})))).status).toBe(409);
  gate.resolve();expect((await first).status).toBe(200);
  expect((await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})))).status).toBe(200);
});
test("rejects malformed selection payloads without vendor access",async()=>{
  const h=harness([]);for(const body of [JSON.stringify({keyIds:[]}),JSON.stringify({keyIds:["1","1"]}),JSON.stringify({keyIds:Array.from({length:2001},(_,i)=>String(i))})]){expect((await h.app.handle(request(vendorSession.id,body))).status).toBe(400);}expect(h.calls).toHaveLength(0);
});


test("routing invalidation failure preserves imported outcome with explicit warning",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};const h=harness([page,page],{invalidate:async()=>{throw new Error("synthetic refresh failure");}});
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));const dto=await response.json();expect(response.status).toBe(200);expect(dto).toMatchObject({imported:1,routingRefreshWarning:true});
});
test("cross-candidate secrets are removed from account labels as well as result names",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret},{id:2,name:`Leaked ${rawSecret}`,key:"sk-synthetic-other-credential-value"}],pages:1}};const h=harness([page,page]);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","2"]})));expect(await response.text()).not.toContain(rawSecret);expect(h.imported.map(account=>account.label)).toEqual(["Existing","Imported Xingchi key"]);
});
test("single-character masking markers never become persisted credentials",async()=>{
 const h=harness([{code:0,data:{items:["*","•","…"].map((mask,id)=>({id:id+1,name:"Masked",key:`sk-synthetic-credential${mask}suffix`})),pages:1}}]);
 const dto=await(await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","2","3"]})))).json();expect(dto).toMatchObject({imported:0,unavailable:3});expect(h.imported).toHaveLength(0);
});


test("import audit records local account target without secret",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};const h=harness([page,page]);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(200);expect(h.audits).toHaveLength(1);const audit=JSON.stringify(h.audits[0]);expect(audit).toContain("xingchi_keys_imported");expect(h.audits[0]).toEqual({access:owner,action:"xingchi_keys_imported",target:"local-account-a",detail:{vendorSessionId:vendorSession.id}});expect(audit).not.toContain("Existing");expect(audit).not.toContain(rawSecret);
});

test("audit failure leaves durable imports successful",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};const h=harness([page,page],{auditFails:true});
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(200);expect(await response.json()).toMatchObject({imported:1,failed:0});expect(h.imported).toHaveLength(1);
});


test("delete is blocked while the selected tenant session is importing",async()=>{
 const gate=Promise.withResolvers<void>();const entered=Promise.withResolvers<void>();
 const h=harness([{code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}}],{create:async()=>{entered.resolve();await gate.promise;}});
 const pending=h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));await entered.promise;
 const deleted=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}`,{method:"DELETE"}));
 expect(deleted.status).toBe(409);expect(await deleted.json()).toMatchObject({error:{code:"session_busy"}});gate.resolve();expect((await pending).status).toBe(200);
});


test("bundled Xingchi provider without stored baseUrl is accepted",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};const h=harness([page,page]);const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(200);expect((await response.json()).imported).toBe(1);
});
test("configured nonofficial provider baseUrl is rejected before vendor GET",async()=>{
 const h=harness([{code:0,data:{items:[]}},{code:0,data:{items:[]}}],{providerBaseUrl:"https://attacker.example"});const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(409);expect(h.calls).toHaveLength(0);
});

test("disabled or missing provider is rejected before vendor GET",async()=>{
 for(const options of [{providerEnabled:false},{missingProvider:true}]){const h=harness([],{...options});expect((await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})))).status).toBe(409);expect(h.calls).toHaveLength(0);}
});

test("candidate list is metadata-only and selected subset is the only local write",async()=>{
 const page={code:0,data:{items:[{id:1,name:"First",key:rawSecret},{id:2,name:"Second",key:"sk-synthetic-second-existing-secret-123"}],pages:1}};
 const h=harness([page,page]);
 const listed=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`));expect(listed.status).toBe(200);expect(await listed.json()).toEqual({keys:[{id:"1",name:"First",importable:true,groupId:null,groupName:null},{id:"2",name:"Second",importable:true,groupId:null,groupName:null}]});expect(h.imported).toHaveLength(0);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["2"]})));expect(response.status).toBe(200);expect(h.imported.map(row=>row.label)).toEqual(["Second"]);expect(await response.text()).not.toContain(rawSecret);
});
test("all selected IDs are validated before any write",async()=>{
 const h=harness([{code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}}]);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","forged"]})));expect(response.status).toBe(400);expect(h.imported).toHaveLength(0);
});

test("candidate listing returns safe metadata only without importing",async()=>{
 const page={code:0,data:{items:[{id:1,name:"First",key:rawSecret},{id:2,name:"Masked",key:"sk-****-masked"}],pages:1}};const h=harness([page]);
 const response=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`));
 expect(response.status).toBe(200);expect(await response.json()).toEqual({keys:[{id:"1",name:"First",importable:true,groupId:null,groupName:null},{id:"2",name:"Masked",importable:false,groupId:null,groupName:null}]});expect(h.imported).toHaveLength(0);
});
test("requested subset alone is imported; missing selected id aborts before any write",async()=>{
 const page={code:0,data:{items:[{id:1,name:"First",key:rawSecret},{id:2,name:"Second",key:"sk-synthetic-second-existing-secret-123"}],pages:1}};
 const selected=harness([page,page]);const response=await selected.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["2"]})));
 expect(response.status).toBe(200);expect(selected.imported.map(row=>row.label)).toEqual(["Second"]);expect(await response.text()).not.toContain("sk-synthetic-second-existing-secret-123");
 const forged=harness([page]);expect((await forged.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","foreign"]})))).status).toBe(400);expect(forged.imported).toHaveLength(0);
});


test("truly absent request body is rejected before any vendor or local write",async()=>{
 const h=harness([]);const response=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/import-keys`,{method:"POST"}));expect(response.status).toBe(400);expect(h.calls).toHaveLength(0);expect(h.imported).toHaveLength(0);
});
test("selection is revalidated against fresh session listing and never another session",async()=>{
 const first={code:0,data:{items:[{id:1,name:"Previewed",key:rawSecret}],pages:1}};
 const h=harness([first,{code:0,data:{items:[{id:2,name:"Changed",key:"sk-synthetic-changed-credential-value"}],pages:1}}]);
 expect((await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`))).status).toBe(200);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(400);expect(await response.json()).toMatchObject({error:{code:"invalid_key_selection"}});expect(h.imported).toHaveLength(0);
 const foreign=harness([],{allowed:false});expect((await foreign.app.handle(new Request("http://localhost/quota/xingchi-vendor-sessions/foreign/keys"))).status).toBe(404);expect(foreign.calls).toHaveLength(0);
});

test("vendor group name is surfaced as display metadata and never blocks import",async()=>{
 const page={code:0,data:{items:[
  {id:1,name:"OpenAI key",key:rawSecret,group_id:3,group_name:"openAI"},
  {id:2,name:"Claude key",key:"sk-synthetic-second-existing-secret-123",group_name:"claude"},
 ],pages:1}};
 const h=harness([page,page]);
 const listed=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`));expect(listed.status).toBe(200);
 expect(await listed.json()).toEqual({keys:[
  {id:"1",name:"OpenAI key",importable:true,groupId:"3",groupName:"openAI"},
  {id:"2",name:"Claude key",importable:true,groupId:null,groupName:"claude"},
 ]});
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));expect(response.status).toBe(200);
 expect(h.imported).toEqual([{secret:rawSecret,vendorSessionId:vendorSession.id,label:"OpenAI key"}]);
 expect(await response.text()).not.toContain("openAI");
});

test("numeric group id without a name yields groupId and a null groupName",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret,group_id:42}],pages:1}};
 const h=harness([page]);
 const dto=await(await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`))).json();
 expect(dto).toEqual({keys:[{id:"1",name:"Existing",importable:true,groupId:"42",groupName:null}]});
});

test("nested group objects supply the display name without breaking import",async()=>{
 const page={code:0,data:{items:[
  {id:1,name:"Nested",key:rawSecret,group:{id:7,name:"deepseek"}},
  {id:2,name:"NestedGroups",key:"sk-synthetic-second-existing-secret-123",groups:{name:"kimi"}},
 ],pages:1}};
 const h=harness([page]);
 const dto=await(await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`))).json();
 expect(dto).toEqual({keys:[
  {id:"1",name:"Nested",importable:true,groupId:"7",groupName:"deepseek"},
  {id:"2",name:"NestedGroups",importable:true,groupId:null,groupName:"kimi"},
 ]});
});

test("oversized, control-character, and secret-bearing group values degrade to null",async()=>{
 const page={code:0,data:{items:[
  {id:1,name:"TooLong",key:rawSecret,group_name:"g".repeat(101)},
  {id:2,name:"Control",key:"sk-synthetic-second-existing-secret-123",group_name:"bad\u0000group"},
  {id:3,name:"Secret",key:"sk-synthetic-third-existing-secret-123",group_name:`leaked ${"sk-synthetic-third-existing-secret-123"}`},
  {id:4,name:"WeirdId",key:"sk-synthetic-fourth-existing-secret-123",group_id:{nested:true},group_name:"claude"},
  {id:5,name:"Blank",key:"sk-synthetic-fifth-existing-secret-123",group_name:"   "},
 ],pages:1}};
 const h=harness([page]);
 const response=await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`));expect(response.status).toBe(200);
 const dto=await response.json();
 expect(dto.keys.map((key:{groupName:string|null})=>key.groupName)).toEqual([null,null,null,"claude",null]);
 expect(dto.keys.map((key:{groupId:string|null})=>key.groupId)).toEqual([null,null,null,null,null]);
 expect(JSON.stringify(dto)).not.toContain("sk-synthetic-third-existing-secret-123");
});

test("absent group fields keep both null and the whole selection importable",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Plain",key:rawSecret},{id:2,name:"Second",key:"sk-synthetic-second-existing-secret-123"}],pages:1}};
 const h=harness([page,page]);
 const listed=await(await h.app.handle(new Request(`http://localhost/quota/xingchi-vendor-sessions/${vendorSession.id}/keys`))).json();
 expect(listed.keys.every((key:{groupId:string|null;groupName:string|null})=>key.groupId===null&&key.groupName===null)).toBe(true);
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1","2"]})));expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({imported:2,duplicates:0,unavailable:0,failed:0});
});

test("a successful import seeds the model catalog before the route snapshot is rebuilt",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};
 const order:string[]=[];
 const h=harness([page],{
  syncModels:async()=>{order.push("sync");return {synced:1};},
  invalidate:async()=>{order.push("invalidate");return 1;},
 });
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));
 expect(response.status).toBe(200);
 expect(order).toEqual(["sync","invalidate"]);
});

test("a discovery failure does not fail the import and is reported as a routing warning",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Existing",key:rawSecret}],pages:1}};
 const h=harness([page],{syncModels:async()=>{throw new Error("probe unavailable");}});
 const response=await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({imported:1,routingRefreshWarning:true});
});

test("no import means no discovery call",async()=>{
 const page={code:0,data:{items:[{id:1,name:"Masked",key:"sk-****-masked"}],pages:1}};
 let synced=0;
 const h=harness([page],{syncModels:async()=>{synced++;return {synced:0};}});
 await h.app.handle(request(vendorSession.id,JSON.stringify({keyIds:["1"]})));
 expect(synced).toBe(0);
});
