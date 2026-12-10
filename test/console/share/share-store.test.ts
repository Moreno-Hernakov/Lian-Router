import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { DrizzleApiKeyStore } from "../../../src/persistence/api-key-store";
import { getDb, type LianRouterDatabase } from "../../../src/persistence/postgres";
import { DrizzleShareLinkStore, hashShareToken } from "../../../src/persistence/share-store";
import { tenants } from "../../../src/persistence/schema";
import { canonicalClientIpKey } from "../../../src/security/ip-boundary";
import { dbDescribe } from "../../helpers/db-gate";

dbDescribe("shared API-key persistence", () => {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const clientIp = "198.51.100.9";
  const clientIpKey = canonicalClientIpKey(clientIp)!;
  let db: LianRouterDatabase;
  let apiKeys: DrizzleApiKeyStore;
  let shares: DrizzleShareLinkStore;

  beforeAll(async () => {
    db = getDb();
    apiKeys = new DrizzleApiKeyStore(db);
    shares = new DrizzleShareLinkStore(db);
    await db.insert(tenants).values(
      [tenantId, otherTenantId].map((id) => ({
        id,
        name: `shared-key-test-${id}`,
        status: "active" as const,
      })),
    );
  });

  afterAll(async () => {
    await db.delete(tenants).where(eq(tenants.id, tenantId));
    await db.delete(tenants).where(eq(tenants.id, otherTenantId));
  });

  async function template(owner = tenantId) {
    const id = randomUUID();
    const token = randomUUID() + randomUUID();
    await apiKeys.create({
      id,
      tenantId: owner,
      keyHash: null,
      keyMode: "share",
      label: "template",
      scopes: ["routing:invoke"],
      keyPrefix: "rk_",
      createdAt: new Date(),
      tokensConsumed: 0,
    });
    await shares.create({ apiKeyId: id, tokenHash: hashShareToken(token), expiresAt: null });
    return { id, token };
  }

  function material(deviceKey: string = randomUUID()) {
    return {
      keyHash: createHash("sha256").update(randomUUID()).digest("hex"),
      keyPrefix: "rk_",
      clientIp,
      clientIpKey,
      keyEncrypted: Buffer.from(randomUUID()),
      deviceKey,
    };
  }

  test("the same IP can enroll in different templates, including the same owner's templates", async () => {
    const templates = await Promise.all([template(), template(), template(otherTenantId)]);
    const issued = await Promise.all(
      templates.map(({ token }) => shares.issueSharedApiKey(hashShareToken(token), material())),
    );
    for (const [index, result] of issued.entries()) {
      expect(result.kind).toBe("issued");
      if (result.kind !== "issued") throw new Error("expected an independently issued child");
      expect(result.parentKeyId).toBe(templates[index]!.id);
      expect(await shares.getActiveSharedKeyForIp(clientIpKey, templates[index]!.id)).toMatchObject({
        id: result.apiKeyId,
        recoverable: true,
      });
    }
  });

  test("concurrent requests through different links of one template issue only one child", async () => {
    const parent = await template();
    const otherToken = randomUUID() + randomUUID();
    await shares.create({ apiKeyId: parent.id, tokenHash: hashShareToken(otherToken), expiresAt: null });
    const results = await Promise.all(
      [parent.token, otherToken].map((token) =>
        shares.issueSharedApiKey(hashShareToken(token), material()),
      ),
    );
    expect(results.map(({ kind }) => kind).sort()).toEqual(["ip_limit", "issued"]);
    const children = await apiKeys.listChildren(tenantId, parent.id);
    expect(children.filter(({ revokedAt }) => !revokedAt)).toHaveLength(1);
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, parent.id)).toMatchObject({
      id: children[0]!.id,
    });
  });

  test("revoking a child permits replacement without affecting another template", async () => {
    const first = await template();
    const other = await template();
    const firstChild = await shares.issueSharedApiKey(hashShareToken(first.token), material());
    const otherChild = await shares.issueSharedApiKey(hashShareToken(other.token), material());
    expect(firstChild.kind).toBe("issued");
    expect(otherChild.kind).toBe("issued");
    if (firstChild.kind !== "issued" || otherChild.kind !== "issued") {
      throw new Error("expected both children");
    }
    expect(await apiKeys.revoke(tenantId, firstChild.apiKeyId, new Date())).toBe(true);
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, first.id)).toBeNull();
    expect((await shares.issueSharedApiKey(hashShareToken(first.token), material())).kind).toBe("issued");
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, other.id)).toMatchObject({
      id: otherChild.apiKeyId,
    });
  });

  test("parent revocation and conversion invalidate only their own children", async () => {
    const revokedParent = await template();
    const convertedParent = await template();
    for (const parent of [revokedParent, convertedParent]) {
      expect((await shares.issueSharedApiKey(hashShareToken(parent.token), material())).kind).toBe("issued");
    }
    expect(await apiKeys.revoke(tenantId, revokedParent.id, new Date())).toBe(true);
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, revokedParent.id)).toBeNull();
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, convertedParent.id)).not.toBeNull();
    expect(
      (
        await apiKeys.update(tenantId, convertedParent.id, {
          keyMode: "personal",
          keyHash: createHash("sha256").update(randomUUID()).digest("hex"),
          keyEncrypted: null,
          keyPrefix: "rk_",
        })
      )?.keyMode,
    ).toBe("personal");
    expect(await shares.getActiveSharedKeyForIp(clientIpKey, convertedParent.id)).toBeNull();
    for (const parent of [revokedParent, convertedParent]) {
      expect((await shares.issueSharedApiKey(hashShareToken(parent.token), material())).kind).toBe(
        "link_unavailable",
      );
      expect((await apiKeys.listChildren(tenantId, parent.id))[0]?.revokedAt).toBeInstanceOf(Date);
    }
  });

  test("reveal stays scoped to the template, device and canonical IP", async () => {
    const first = await template();
    const second = await template();
    const deviceKey = "same-browser-device";
    const firstMaterial = material(deviceKey);
    const secondMaterial = material(deviceKey);
    expect((await shares.issueSharedApiKey(hashShareToken(first.token), firstMaterial)).kind).toBe("issued");
    expect((await shares.issueSharedApiKey(hashShareToken(second.token), secondMaterial)).kind).toBe("issued");
    expect(await shares.revealSharedKeyForDevice(hashShareToken(first.token), clientIpKey, deviceKey)).toEqual({
      ciphertext: firstMaterial.keyEncrypted,
    });
    expect(await shares.revealSharedKeyForDevice(hashShareToken(second.token), clientIpKey, deviceKey)).toEqual({
      ciphertext: secondMaterial.keyEncrypted,
    });
    expect(await shares.revealSharedKeyForDevice(hashShareToken(first.token), clientIpKey, "another-device")).toBeNull();
    expect(await shares.revealSharedKeyForDevice(hashShareToken(first.token), "v4:0", deviceKey)).toBeNull();
    const empty = await template();
    expect(await shares.revealSharedKeyForDevice(hashShareToken(empty.token), clientIpKey, deviceKey)).toBeNull();
  });
});
