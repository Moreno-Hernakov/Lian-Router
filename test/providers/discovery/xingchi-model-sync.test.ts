import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { dbDescribe } from "../../helpers/db-gate";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { models, providerAccounts, providers, tenants } from "../../../src/persistence/schema";
import { encryptCredential, setCredentialEncryptionKeyForTesting } from "../../../src/security/crypto";
import { createProviderProbingServiceForTests } from "../../../src/providers/discovery/probing-service";
import { accountCatalogModelIds } from "../../../src/providers/discovery/account-catalog";

dbDescribe("xingchi model sync", () => {
  let db: LianRouterDatabase;
  const tenant = randomUUID();
  const foreignTenant = randomUUID();
  let accountA = "";
  let accountB = "";
  let foreign = "";
  let insertedProvider = false;
  let answers: Record<string, string[] | null>;
  const calls: Array<{ url: string; auth: string }> = [];

  const service = () =>
    createProviderProbingServiceForTests({
      db,
      outboundFetchFor: () => ({
        fetch: async (input, init) => {
          const auth = new Headers(init?.headers).get("authorization") ?? "";
          calls.push({ url: String(input), auth });
          const answer = answers[auth];
          return answer === null
            ? Response.json({ error: "synthetic refusal" }, { status: 401 })
            : Response.json({
                object: "list",
                data: (answer ?? []).map((id) => ({
                  id,
                  context_length: 32000,
                  max_output_tokens: 4096,
                })),
              });
        },
      }),
    });

  let originalBaseUrl: string | null = null;

  beforeAll(async () => {
    db = getDb();
    setCredentialEncryptionKeyForTesting(randomBytes(32));
    await db.insert(tenants).values([
      { id: tenant, name: "test", status: "active" },
      { id: foreignTenant, name: "foreign", status: "active" },
    ]);
    const [existingProvider] = await db
      .select({ baseUrl: providers.baseUrl })
      .from(providers)
      .where(eq(providers.id, "xingchi"))
      .limit(1);
    if (existingProvider) {
      originalBaseUrl = existingProvider.baseUrl;
    } else {
      await db.insert(providers).values({ id: "xingchi", enabled: true, baseUrl: null });
      insertedProvider = true;
    }
  });

  beforeEach(async () => {
    calls.length = 0;
    await db.update(providers).set({ baseUrl: null }).where(eq(providers.id, "xingchi"));
    await db.delete(providerAccounts).where(eq(providerAccounts.providerId, "xingchi"));
    await db.delete(models).where(eq(models.providerId, "xingchi"));
    const rows = await db
      .insert(providerAccounts)
      .values([
        {
          tenantId: tenant,
          providerId: "xingchi",
          label: "A",
          credentialKind: "api_key",
          credentialCiphertext: encryptCredential("synthetic-key-a"),
        },
        {
          tenantId: tenant,
          providerId: "xingchi",
          label: "B",
          credentialKind: "api_key",
          credentialCiphertext: encryptCredential("synthetic-key-b"),
        },
        {
          tenantId: foreignTenant,
          providerId: "xingchi",
          label: "foreign",
          credentialKind: "api_key",
          credentialCiphertext: encryptCredential("synthetic-key-foreign"),
        },
      ])
      .returning({ id: providerAccounts.id });
    [accountA, accountB, foreign] = rows.map((row) => row.id) as [string, string, string];
    answers = {
      "Bearer synthetic-key-a": ["gpt-a", "shared"],
      "Bearer synthetic-key-b": ["claude-b", "shared"],
      "Bearer synthetic-key-foreign": ["foreign"],
    };
  });

  afterAll(async () => {
    await db.delete(providerAccounts).where(eq(providerAccounts.providerId, "xingchi"));
    await db.delete(models).where(eq(models.providerId, "xingchi"));
    if (insertedProvider) {
      await db.delete(providers).where(eq(providers.id, "xingchi"));
    } else {
      await db.update(providers).set({ baseUrl: originalBaseUrl }).where(eq(providers.id, "xingchi"));
    }
    await db.delete(tenants).where(eq(tenants.id, tenant));
    await db.delete(tenants).where(eq(tenants.id, foreignTenant));
    setCredentialEncryptionKeyForTesting(undefined);
  });

  async function catalog(id: string) {
    const [row] = await db
      .select({ catalog: providerAccounts.modelCatalog })
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id));
    return accountCatalogModelIds(row?.catalog).sort();
  }

  test("legacy Xingchi without registry or persisted base discovers selected API key only", async () => {
    expect((await service().syncAccountModels(tenant, "xingchi", accountA)).synced).toBe(2);
    expect(calls).toEqual([{ url: "https://api.xingchiapi.com/v1/models", auth: "Bearer synthetic-key-a" }]);
    expect(await catalog(accountA)).toEqual(["gpt-a", "shared"]);
    expect(await catalog(accountB)).toEqual([]);
    const rows = await db.select().from(models).where(eq(models.providerId, "xingchi"));
    expect(rows.find((row) => row.modelId === "gpt-a")).toMatchObject({
      contextLimit: 32000,
      outputLimit: 4096,
    });
  });

  test("provider Fetch unions real per-key catalogs without foreign account traffic", async () => {
    await service().syncModels(tenant, "xingchi");
    expect(await catalog(accountA)).toEqual(["gpt-a", "shared"]);
    expect(await catalog(accountB)).toEqual(["claude-b", "shared"]);
    expect(calls).toHaveLength(2);
    expect(calls.some((call) => call.auth.includes("foreign"))).toBe(false);
    const discovered = await db.select().from(models).where(eq(models.providerId, "xingchi"));
    expect(discovered.map((row) => row.modelId).sort()).toEqual(["claude-b", "gpt-a", "shared"]);
    expect(discovered.find((row) => row.modelId === "claude-b")).toMatchObject({
      wireFamily: "messages",
      endpointPath: "/v1/messages",
    });
    expect(discovered.find((row) => row.modelId === "gpt-a")).toMatchObject({
      wireFamily: "chat",
      endpointPath: "/v1/chat/completions",
    });
  });

  test("foreign selected account is denied before egress", async () => {
    await expect(service().syncAccountModels(tenant, "xingchi", foreign)).rejects.toMatchObject({
      status: 404,
    });
    expect(calls).toHaveLength(0);
  });

  test("one key refusal preserves its prior catalog while successful sibling refreshes", async () => {
    await db
      .update(providerAccounts)
      .set({
        modelCatalog: [
          {
            modelId: "retained",
            endpointPath: "/v1/chat/completions",
            wireFamily: "chat",
            syncedAt: new Date().toISOString(),
          },
        ],
      })
      .where(eq(providerAccounts.id, accountB));
    answers["Bearer synthetic-key-b"] = null;
    expect((await service().syncModels(tenant, "xingchi")).synced).toBeGreaterThan(0);
    expect(await catalog(accountB)).toEqual(["retained"]);
    expect(await catalog(accountA)).toEqual(["gpt-a", "shared"]);
  });

  test("empty or total refused model lists fail truthfully without wiping account catalog", async () => {
    answers["Bearer synthetic-key-a"] = [];
    await expect(service().syncAccountModels(tenant, "xingchi", accountA)).rejects.toMatchObject({
      status: 502,
    });
    answers["Bearer synthetic-key-a"] = null;
    answers["Bearer synthetic-key-b"] = null;
    await expect(service().syncModels(tenant, "xingchi")).rejects.toMatchObject({ status: 502 });
  });

  test("explicit nonofficial Xingchi base is rejected before outbound discovery", async () => {
    await db
      .update(providers)
      .set({ baseUrl: "https://attacker.example/v1" })
      .where(eq(providers.id, "xingchi"));
    await expect(service().syncAccountModels(tenant, "xingchi", accountA)).rejects.toMatchObject({
      status: 409,
    });
    expect(calls).toHaveLength(0);
  });

  test("unreadable one-key ciphertext does not prevent successful sibling discovery", async () => {
    await db
      .update(providerAccounts)
      .set({ credentialCiphertext: Buffer.from("invalid-ciphertext") })
      .where(eq(providerAccounts.id, accountB));
    expect((await service().syncModels(tenant, "xingchi")).synced).toBe(2);
    expect(await catalog(accountA)).toEqual(["gpt-a", "shared"]);
    expect(calls).toHaveLength(1);
  });
});
