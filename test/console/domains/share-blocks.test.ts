import { describe, expect, test } from "bun:test";
import { createShareBlockRoutes } from "../../../src/console/domains/share-blocks/routes";
import { createAccessDecision } from "../../../src/security/access-control";
import { blockKeyMatchesClient } from "../../../src/security/ip-boundary";
import type {
  ShareIpBlockCreateResult,
  ShareIpBlockInput,
  ShareIpBlockRow,
  ShareIpBlockStore,
} from "../../../src/persistence/share-block-store";

interface StoredBlock {
  readonly id: string;
  readonly tenantId: string;
  readonly ip: string;
  readonly ipKey: string;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly releaseAt: string | null;
  released: boolean;
}

/** In-memory store: only what the routes exercise, keyed by tenant like the Drizzle one. */
function fakeBlockStore() {
  const rows = new Map<string, StoredBlock>();
  const store: ShareIpBlockStore = {
    async list(tenantId) {
      return [...rows.values()]
        .filter((row) => row.tenantId === tenantId && !row.released)
        .map<ShareIpBlockRow>((row) => ({
          id: row.id,
          ip: row.ip,
          ipKey: row.ipKey,
          label: null,
          reason: row.reason,
          createdAt: row.createdAt,
          releaseAt: row.releaseAt,
        }));
    },
    async create(tenantId, input: ShareIpBlockInput): Promise<ShareIpBlockCreateResult> {
      const existing = [...rows.values()].find(
        (row) => row.tenantId === tenantId && row.ipKey === input.ipKey && !row.released,
      );
      if (existing) return { id: existing.id, ipKey: existing.ipKey, revoked: [] };
      const row: StoredBlock = {
        id: `block-${rows.size + 1}`,
        tenantId,
        ip: input.ip,
        ipKey: input.ipKey,
        reason: input.reason ?? null,
        createdAt: "2026-01-01T00:00:00.000Z",
        releaseAt: input.releaseAt === undefined || input.releaseAt === null ? null : input.releaseAt.toISOString(),
        released: false,
      };
      rows.set(row.id, row);
      return { id: row.id, ipKey: row.ipKey, revoked: [] };
    },
    async release(tenantId, blockId) {
      const row = rows.get(blockId);
      if (!row || row.tenantId !== tenantId || row.released) return false;
      row.released = true;
      return true;
    },
    async isBlocked(tenantId, clientIpKey) {
      return [...rows.values()].some(
        (row) => row.tenantId === tenantId && !row.released && blockKeyMatchesClient(row.ipKey, clientIpKey),
      );
    },
  };
  return { store, rows };
}

const writer = createAccessDecision({ id: "writer", tenantId: "tenant-1", scopes: ["dashboard:read", "dashboard:write"] });
const reader = createAccessDecision({ id: "reader", tenantId: "tenant-1", scopes: ["dashboard:read"] });
const outsider = createAccessDecision({ id: "other", tenantId: "tenant-2", scopes: ["dashboard:read", "dashboard:write"] });

function routerWith(store: ShareIpBlockStore, access = writer) {
  return createShareBlockRoutes({
    store,
    accessResolver: () => access,
  });
}

function post(body: unknown): Request {
  return new Request("http://internal.test/share-blocks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("share IP-block console routes", () => {
  test("requires an authenticated tenant session", async () => {
    const { store } = fakeBlockStore();
    const router = createShareBlockRoutes({ store, accessResolver: () => undefined });
    const response = await router.handle(new Request("http://internal.test/share-blocks"));
    expect(response.status).toBe(401);
  });

  test("lists only the caller's tenant and refuses a read-scoped mutation", async () => {
    const { store } = fakeBlockStore();
    await routerWith(store).handle(post({ ip: "203.0.113.9", reason: "abuse" }));

    const outsiderList = await routerWith(store, outsider).handle(
      new Request("http://internal.test/share-blocks"),
    );
    expect(outsiderList.status).toBe(200);
    const outsiderBody: { blocks: unknown[] } = await outsiderList.json();
    expect(outsiderBody.blocks).toHaveLength(0);

    const readerPost = await routerWith(store, reader).handle(post({ ip: "203.0.113.10" }));
    expect(readerPost.status).toBe(403);
  });

  test("adds an address, normalizes a CIDR range, and releases the block", async () => {
    const { store, rows } = fakeBlockStore();
    const router = routerWith(store);

    const added = await router.handle(post({ ip: "203.0.113.9", reason: "repeated abuse" }));
    expect(added.status).toBe(201);
    const addedBody: { block: { id: string; ip: string; reason: string } } = await added.json();
    expect(addedBody.block.ip).toBe("203.0.113.9");
    expect(addedBody.block.reason).toBe("repeated abuse");

    const ranged = await router.handle(post({ ip: "10.1.2.3/8", reason: "range" }));
    expect(ranged.status).toBe(201);
    const rangedBody: { block: { ip: string; ipKey: string } } = await ranged.json();
    expect(rangedBody.block.ip).toBe("10.0.0.0/8");
    expect(rangedBody.block.ipKey).toBe("v4cidr:167772160/8");

    expect(await store.isBlocked("tenant-1", "v4:3405803785")).toBe(true);
    expect(await store.isBlocked("tenant-1", "v4:167772161")).toBe(true);

    const listed = await router.handle(new Request("http://internal.test/share-blocks"));
    const listedBody: { blocks: Array<{ id: string }> } = await listed.json();
    expect(listedBody.blocks).toHaveLength(2);

    const released = await router.handle(
      new Request("http://internal.test/share-blocks", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: addedBody.block.id }),
      }),
    );
    expect(released.status).toBe(200);
    expect(rows.get(addedBody.block.id)?.released).toBe(true);

    const missing = await router.handle(
      new Request("http://internal.test/share-blocks", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: addedBody.block.id }),
      }),
    );
    expect(missing.status).toBe(404);
  });

  test("rejects a malformed target without writing a row", async () => {
    const { store, rows } = fakeBlockStore();
    const response = await routerWith(store).handle(post({ ip: "not-an-address" }));
    expect(response.status).toBe(422);
    expect(rows.size).toBe(0);
  });
});
