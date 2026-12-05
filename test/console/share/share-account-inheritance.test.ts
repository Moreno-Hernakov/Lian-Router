import { expect, test } from "bun:test";
import type { LianRouterDatabase } from "../../../src/persistence/postgres";
import { DrizzleShareLinkStore } from "../../../src/persistence/share-store";

test("issuance copies policy once and later parent edits do not change the child", async () => {
  const parent = { id: "parent", tenantId: "tenant", label: "template", scopes: ["routing:invoke"], providerAccountAllowlist: ["leaf"], primaryVendorSessionId: "session", providerAllowlist: ["xingchi"], modelAllowlist: ["xingchi/gpt-5"], networkPoolId: "pool" };
  let copied: Record<string, unknown> | undefined;
  let read = 0;
  const tx = { select: () => {
    const rows = ++read === 1 ? [{ id: "link", apiKeyId: "parent" }] : read === 2 ? [parent] : [{ id: "link" }];
    const q = { from: () => q, where: () => q, limit: () => q, for: () => Promise.resolve(rows), then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve) };
    return q;
  }, insert: () => ({ values: (value: Record<string, unknown>) => { copied = structuredClone(value); return { returning: async () => [{ id: "child", tenantId: "tenant", createdAt: new Date() }] }; } }) };
  const db = { transaction: async (fn: (value: typeof tx) => unknown) => fn(tx) } as unknown as LianRouterDatabase;
  expect((await new DrizzleShareLinkStore(db).issueSharedApiKey("token", { keyHash: "hash", keyPrefix: "rk_", clientIp: "192.0.2.1", clientIpKey: "ip", deviceKey: "device", keyEncrypted: Buffer.from("secret") })).kind).toBe("issued");
  parent.providerAccountAllowlist = ["new-leaf"];
  parent.primaryVendorSessionId = "new-session";
  expect(copied?.providerAccountAllowlist).toEqual(["leaf"]);
  expect(copied?.primaryVendorSessionId).toBe("session");
  expect(copied?.providerAllowlist).toEqual(["xingchi"]);
  expect(copied?.networkPoolId).toBe("pool");
});
