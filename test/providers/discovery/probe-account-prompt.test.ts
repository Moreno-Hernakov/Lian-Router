import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { dbDescribe } from "../../helpers/db-gate";
import { encryptCredential } from "../../../src/security/crypto";
import { models, providerAccounts, providers } from "../../../src/persistence/schema";
import { createProviderProbingServiceForTests } from "../../../src/providers/discovery/probing-service";

/**
 * The probe must carry the account's prompt, or a group gated on a client
 * fingerprint (xingchi's Claude models answer only "Claude Code" clients)
 * reports 403 to the probe while live traffic succeeds.
 */
dbDescribe("probe carries the account system prompt", () => {
  let db: LianRouterDatabase;
  const providerId = `probe-prompt-${randomUUID().slice(0, 8)}`;
  const accountId = randomUUID();
  const tenantId = randomUUID();
  const modelId = "probe-prompt-model";

  beforeAll(async () => {
    db = getDb();
    await db.insert(providers).values({
      id: providerId,
      enabled: true,
      baseUrl: "https://example.test/v1",
      wireFamilyDefault: "responses",
    });
    await db.insert(models).values({
      providerId,
      modelId,
      wireFamily: "responses",
      endpointPath: "/v1/responses",
      enabled: true,
      source: "discovered",
    });
    await db.insert(providerAccounts).values({
      id: accountId,
      providerId,
      tenantId: null,
      label: "gated key",
      credentialKind: "api_key",
      credentialCiphertext: encryptCredential("sk-gated"),
      status: "active",
      systemPrompt: "You are Claude Code.",
    });
  });

  afterAll(async () => {
    await db.delete(providerAccounts).where(eq(providerAccounts.id, accountId));
    await db.delete(models).where(eq(models.providerId, providerId));
    await db.delete(providers).where(eq(providers.id, providerId));
  });

  test("the outbound probe body carries the account prompt", async () => {
    const bodies: string[] = [];
    // The probe dispatches through the real adapter, so the assertion is on the
    // encoded upstream body — exactly what the vendor gate reads.
    const upstreamFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(typeof init?.body === "string" ? init.body : String(init?.body ?? ""));
      return new Response(
        JSON.stringify({
          object: "response",
          status: "completed",
          output: [{ content: [{ type: "output_text", text: "ok" }] }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const probing = createProviderProbingServiceForTests({
      db,
      outboundFetchFor: () => ({ fetch: upstreamFetch }),
    });
    await probing.probeModel(tenantId, providerId, { modelId, accountId });
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies[0]).toContain("You are Claude Code.");
  });
});
