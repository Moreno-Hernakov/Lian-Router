import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabaseSnapshotBuilder } from "../../../src/transport/routing/route-catalog";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { dbDescribe } from "../../helpers/db-gate";
import { models, providerAccounts, providers } from "../../../src/persistence/schema";

dbDescribe("route snapshot — per-account model catalog gate", () => {
  let db: LianRouterDatabase;
  const providerId = `catalog-gate-${randomUUID().slice(0, 8)}`;
  const openaiAccount = randomUUID();
  const claudeAccount = randomUUID();
  const emptyAccount = randomUUID();

  beforeAll(async () => {
    db = getDb();
    await db.insert(providers).values({ id: providerId, enabled: true, baseUrl: "https://example.test/v1" });
    await db.insert(models).values([
      {
        providerId,
        modelId: "gpt-gate",
        wireFamily: "responses",
        endpointPath: "/v1/responses",
        enabled: true,
        source: "discovered",
      },
      {
        providerId,
        modelId: "claude-gate",
        wireFamily: "responses",
        endpointPath: "/v1/responses",
        enabled: true,
        source: "discovered",
      },
    ]);
    await db.insert(providerAccounts).values([
      {
        id: openaiAccount,
        providerId,
        label: "openai key",
        credentialKind: "api_key",
        status: "active",
        modelCatalog: [
          { modelId: "gpt-gate", endpointPath: "/v1/responses", wireFamily: "responses", syncedAt: "2026-12-01T00:00:00.000Z" },
        ],
      },
      {
        id: claudeAccount,
        providerId,
        label: "anthropic key",
        credentialKind: "api_key",
        status: "active",
        modelCatalog: [
          { modelId: "claude-gate", endpointPath: "/v1/responses", wireFamily: "responses", syncedAt: "2026-12-01T00:00:00.000Z" },
        ],
        systemPrompt: "You are Claude Code.",
      },
      {
        id: emptyAccount,
        providerId,
        label: "unsynced key",
        credentialKind: "api_key",
        status: "active",
      },
    ]);
  });

  afterAll(async () => {
    await db.delete(providerAccounts).where(eq(providerAccounts.providerId, providerId));
    await db.delete(models).where(eq(models.providerId, providerId));
    await db.delete(providers).where(eq(providers.id, providerId));
  });

  async function candidatesFor(modelId: string) {
    const built = await createDatabaseSnapshotBuilder(db)();
    return built.candidates.filter(
      (candidate) => candidate.provider_id === providerId && candidate.model_id === modelId,
    );
  }

  test("an account whose catalog lacks the model is skipped", async () => {
    const gpt = await candidatesFor("gpt-gate");
    const accountIds = gpt.map((candidate) => candidate.provider_account_id);
    expect(accountIds).toContain(openaiAccount);
    expect(accountIds).not.toContain(claudeAccount);
  });

  test("an empty catalog stays eligible for every model", async () => {
    for (const modelId of ["gpt-gate", "claude-gate"]) {
      const candidates = await candidatesFor(modelId);
      expect(candidates.map((candidate) => candidate.provider_account_id)).toContain(emptyAccount);
    }
  });

  test("the account prompt overrides the provider prompt on its candidate", async () => {
    const claude = await candidatesFor("claude-gate");
    const candidate = claude.find((entry) => entry.provider_account_id === claudeAccount);
    expect(candidate?.system_prompt).toBe("You are Claude Code.");
    const empty = claude.find((entry) => entry.provider_account_id === emptyAccount);
    expect(empty?.system_prompt).toBeUndefined();
  });
});
