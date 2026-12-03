import type { SQL } from "drizzle-orm";
import { expect, test } from "bun:test";
import type { LianRouterDatabase } from "../../../src/persistence/postgres";
import { DrizzleXingchiVendorSessionStore } from "../../../src/providers/integrations/xingchi/xingchi-vendor-session-store";
import { encryptCredential, decryptCredentialToString, setCredentialEncryptionKeyForTesting } from "../../../src/security/crypto";
import { randomBytes } from "node:crypto";

test("rotated credentials survive failed profile validation and concurrent consumers refresh once", async () => {
  setCredentialEncryptionKeyForTesting(randomBytes(32));
  const nextAccess = `e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600,email:"owner@example.test"})).toString("base64url")}.synthetic-signature`;
  let row = { id:"session-a", tenantId:"tenant-a", email:"owner@example.test", accessCiphertext:encryptCredential("expired"), refreshCiphertext:encryptCredential("old-refresh"), accessExpiresAt:new Date(0) };
  let tail=Promise.resolve();
  const query = () => ({from:()=>({where:()=>Object.assign(Promise.resolve([row]),{for:async()=>[row]})})});
  const tx = {select:query,update:()=>({set:(patch:Partial<typeof row>)=>({where:async()=>{row={...row,...patch};}})})};
  const fixture = {select:query,transaction:async <T>(work:(value:typeof tx)=>Promise<T>):Promise<T>=>{
    const prior=tail; const lock=Promise.withResolvers<void>();tail=lock.promise;await prior;
    try{return await work(tx);}finally{lock.resolve();}
  }};
  // A deliberately narrow in-memory Drizzle fixture exercises the store's row lock and write ordering.
  const store = new DrizzleXingchiVendorSessionStore(fixture as unknown as LianRouterDatabase);
  let refreshes=0;
  const fetcher=Object.assign(async(input:Parameters<typeof fetch>[0])=>{
    if(String(input).endsWith("/auth/refresh")){refreshes++;return Response.json({code:0,data:{access_token:nextAccess,refresh_token:"next-refresh"}});}
    throw new Error("synthetic profile transport failure");
  },{preconnect:fetch.preconnect});
  try {
    const results=await Promise.all([store.usableToken("tenant-a","session-a",fetcher),store.usableToken("tenant-a","session-a",fetcher)]);
    expect(results).toEqual([null,null]);
    expect(refreshes).toBe(1);
    expect(decryptCredentialToString(row.refreshCiphertext)).toBe("next-refresh");
    expect(decryptCredentialToString(row.accessCiphertext)).toBe(nextAccess);
  } finally {setCredentialEncryptionKeyForTesting(undefined);}
});

test("session delete preserves key ciphertext and primary health state; reconnect updates only exact owned identity",async()=>{
  const {PgDialect}=await import("drizzle-orm/pg-core");
  const {providerAccounts,xingchiVendorSessions}=await import("../../../src/persistence/schema");
  const dialect=new PgDialect();setCredentialEncryptionKeyForTesting(randomBytes(32));
  const session={id:"session-a",tenantId:"tenant-a",email:"owner@example.test",accessCiphertext:encryptCredential("old-access"),refreshCiphertext:encryptCredential("old-refresh"),accessExpiresAt:new Date(0),connectedAt:new Date(0)};
  const foreign={...session,id:"session-b",tenantId:"tenant-b"};
  let sessions=[session,foreign];
  const cipher=encryptCredential("synthetic-inference-key");
  let accounts=[{id:"key-a",tenantId:"tenant-a",vendorSessionId:"session-a" as string|null,accountEmail:"owner@example.test" as string|null,credentialCiphertext:cipher,isPrimary:true,status:"active"},{id:"key-b",tenantId:"tenant-b",vendorSessionId:"session-b" as string|null,accountEmail:"other@example.test" as string|null,credentialCiphertext:cipher,isPrimary:false,status:"disabled"}];
  const params=(condition:SQL)=>dialect.sqlToQuery(condition).params;
  const tx={
    select:()=>({from:()=>({where:(condition:SQL)=>({for:async()=>{const values=params(condition);return sessions.filter(row=>values.includes(row.id)&&values.includes(row.tenantId));}})})}),
    update:(table:unknown)=>({set:(patch:Record<string,unknown>)=>({where:(condition:SQL)=>{
      const values=params(condition);
      if(table===providerAccounts){accounts=accounts.map(row=>values.includes(row.vendorSessionId)&&values.includes(row.tenantId)?{...row,...patch}:row);return Promise.resolve();}
      return {returning:async()=>{const rows=sessions.filter(row=>values.includes(row.id)&&values.includes(row.tenantId)&&values.includes(row.email));sessions=sessions.map(row=>rows.includes(row)?{...row,...patch}:row);return sessions.filter(row=>rows.some(old=>old.id===row.id));}};
    }})}),
    delete:(table:unknown)=>({where:(condition:SQL)=>({returning:async()=>{expect(table).toBe(xingchiVendorSessions);const values=params(condition);const removed=sessions.filter(row=>values.includes(row.id)&&values.includes(row.tenantId));sessions=sessions.filter(row=>!removed.includes(row));return removed;}})}),
  };
  const fixture={transaction:async<T>(work:(transaction:typeof tx)=>Promise<T>)=>work(tx)};
  const store=new DrizzleXingchiVendorSessionStore(fixture as unknown as LianRouterDatabase);
  const input={email:"owner@example.test",accessToken:"new-access",refreshToken:"new-refresh",expiresAt:new Date(Date.now()+3600000).toISOString(),plan:"user",balance:null,bnd:null};
  try {
    expect(await store.reconnect("tenant-b","session-a",input)).toBeNull();
    expect(await store.reconnect("tenant-a","session-a",{...input,email:"wrong@example.test"})).toBeNull();
    const refreshed=await store.reconnect("tenant-a","session-a",input);expect(refreshed?.id).toBe("session-a");expect(sessions).toHaveLength(2);expect(decryptCredentialToString(sessions[0]!.accessCiphertext)).toBe("new-access");
    expect(await store.delete("tenant-b","session-a")).toBe(false);
    expect(await store.delete("tenant-a","session-a")).toBe(true);
    expect(accounts[0]).toEqual({id:"key-a",tenantId:"tenant-a",vendorSessionId:null,accountEmail:null,credentialCiphertext:cipher,isPrimary:true,status:"active"});
    expect(accounts[1]!.vendorSessionId).toBe("session-b");expect(sessions.map(row=>row.id)).toEqual(["session-b"]);
  } finally {setCredentialEncryptionKeyForTesting(undefined);}
});
