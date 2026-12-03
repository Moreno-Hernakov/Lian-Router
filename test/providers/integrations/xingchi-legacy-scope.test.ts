import { expect, test } from "bun:test";
import { ownedXingchiLegacyEmails, refreshOwnedXingchiLegacySessions, type XingchiLegacyAccountBinding } from "../../../src/providers/integrations/xingchi/xingchi-legacy-scope";

test("global legacy identities can refresh only enabled tenant account_email bindings",async()=>{
  const rows: XingchiLegacyAccountBinding[]=[
    {tenantId:"tenant-a",vendorSessionId:null,email:"A@example.test"},
    {tenantId:"tenant-b",vendorSessionId:null,email:"b@example.test"},
    {tenantId:null,vendorSessionId:null,email:"global@example.test"},
    {tenantId:"tenant-a",vendorSessionId:"vendor-session",email:"linked@example.test"},
    {tenantId:"tenant-a",vendorSessionId:null,email:null},
  ];
  const called:string[]=[];
  const result=await refreshOwnedXingchiLegacySessions(rows,new Set(["tenant-a"]),async email=>{called.push(email);return email;});
  expect(called).toEqual(["a@example.test"]);expect(result).toEqual(called);
  expect(ownedXingchiLegacyEmails(rows,new Set())).toEqual([]);
});
