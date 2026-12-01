import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { dbDescribe } from "../../helpers/db-gate";
import { encryptCredential } from "../../../src/security/crypto";
import { models, providerAccounts, providers } from "../../../src/persistence/schema";
import { createProviderProbingServiceForTests } from "../../../src/providers/discovery/probing-service";
import { accountCatalogModelIds } from "../../../src/providers/discovery/account-catalog";
import { GatewayError } from "../../../src/transport/gateway-error";

/** Discovery fetch that answers per key, so each account can differ. */
function catalogFetch(answers: Record<string, readonly string[]>) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const presented = headers.get("authorization") ?? headers.get("x-api-key") ?? "";
    const key = Object.keys(answers).find((candidate) => presented.includes(candidate));
    const ids = key === undefined ? [] : (answers[key] ?? []);
    return new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

dbDescribe("probing service — per-account catalog union and pruning", () => {
  let db: LianRouterDatabase;
  const providerId = `catalog-sync-${randomUUID().slice(0, 8)}`;
  const tenantId = randomUUID();
  let accountA = "";
  let accountB = "";
  let answers: Record<string, readonly string[]> = {};

  const service = () =>
    createProviderProbingServiceForTests({
      db,
      outboundFetchFor: () => ({ fetch: catalogFetch(answers) }),
    });

  beforeAll(async () => {
    db = getDb();
  });

  beforeEach(async () => {
    await db.delete(providerAccounts).where(eq(providerAccounts.providerId, providerId));
    await db.delete(models).where(eq(models.providerId, providerId));
    await db.delete(providers).where(eq(providers.id, providerId));
    await db.insert(providers).values({
      id: providerId,
      enabled: true,
      baseUrl: "https://example.test/v1",
      wireFamilyDefault: "responses",
    });
    const rows = await db
      .insert(providerAccounts)
      .values([
        {
          providerId,
          label: "openai key",
          credentialKind: "api_key",
          credentialCiphertext: encryptCredential("sk-openai-key"),
          credentialFingerprint: `fp-a-${providerId}`,
          status: "active",
        },
        {
          providerId,
          label: "anthropic key",
          credentialKind: "api_key",
          credentialCiphertext: encryptCredential("sk-anthropic-key"),
          credentialFingerprint: `fp-b-${providerId}`,
          status: "active",
        },
      ])
      .returning();
    accountA = rows[0]!.id;
    accountB = rows[1]!.id;
  });

  afterAll(async () => {
    await db.delete(providerAccounts).where(eq(providerAccounts.providerId, providerId));
    await db.delete(models).where(eq(models.providerId, providerId));
    await db.delete(providers).where(eq(providers.id, providerId));
  });

  async function catalogOf(accountId: string): Promise<string[]> {
    const rows = await db
      .select({ catalog: providerAccounts.modelCatalog })
      .from(providerAccounts)
      .where(eq(providerAccounts.id, accountId));
    return accountCatalogModelIds(rows[0]?.catalog);
  }

  async function modelIds(): Promise<string[]> {
    const rows = await db
      .select({ modelId: models.modelId })
      .from(models)
      .where(eq(models.providerId, providerId));
    return rows.map((row) => row.modelId).sort();
  }

  test("each key records its own slice and the provider list is the union", async () => {
    answers = { "sk-openai-key": ["gpt-sync"], "sk-anthropic-key": ["claude-sync"] };
    const result = await service().syncModels(tenantId, providerId);
    expect(result.synced).toBe(2);
    expect((await catalogOf(accountA)).sort()).toEqual(["gpt-sync"]);
    expect((await catalogOf(accountB)).sort()).toEqual(["claude-sync"]);
    expect(await modelIds()).toEqual(["claude-sync", "gpt-sync"]);
  });

  test("a model no account lists any more is deleted; a live one survives", async () => {
    answers = { "sk-openai-key": ["gpt-sync"], "sk-anthropic-key": ["claude-sync"] };
    await service().syncModels(tenantId, providerId);

    // The first key now answers nothing, the second still serves its model.
    answers = { "sk-openai-key": [], "sk-anthropic-key": ["claude-sync"] };
    await service().syncModels(tenantId, providerId);

    expect(await catalogOf(accountA)).toEqual([]);
    expect(await catalogOf(accountB)).toEqual(["claude-sync"]);
    expect(await modelIds()).toEqual(["claude-sync"]);
  });

  test("syncAccountModels reads only the named key", async () => {
    answers = { "sk-anthropic-key": ["claude-sync"] };
    const result = await service().syncAccountModels(tenantId, providerId, accountB);
    expect(result.synced).toBe(1);
    expect(await catalogOf(accountB)).toEqual(["claude-sync"]);
    expect(await catalogOf(accountA)).toEqual([]);
  });

  test("syncAccountModels rejects an account outside the tenant", async () => {
    const failure = await service()
      .syncAccountModels(tenantId, providerId, randomUUID())
      .then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayError);
    if (!(failure instanceof GatewayError)) throw new Error("expected a GatewayError");
    expect(failure.status).toBe(404);
  });
});
