// Share IP-block persistence: addresses refused shared access.
//
// A block is tenant-scoped and keyed on the canonical client-IP value the
// gateway writes into `api_keys.issued_client_ip_key`, so matching a block is
// an index lookup rather than a re-parse. Blocking an address also revokes the
// live child keys it holds: enrollment is refused by the issue handler, and
// invocation stops because revoked keys fail hash lookup in the gateway.

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { LianRouterDatabase } from "./postgres";
import { apiKeys, shareIpBlocks } from "./schema";
import { blockKeyMatchesClient } from "../security/ip-boundary";

/** One active block, as the console renders it. */
export interface ShareIpBlockRow {
  readonly id: string;
  readonly ip: string;
  readonly ipKey: string;
  readonly label: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly releaseAt: string | null;
}

export interface ShareIpBlockInput {
  readonly ip: string;
  readonly ipKey: string;
  readonly reason?: string | null;
  readonly releaseAt?: Date | null;
  readonly childKeyId?: string | null;
}

export interface ShareIpBlockCreateResult {
  readonly id: string;
  readonly ipKey: string;
  readonly revoked: readonly string[];
}

export interface ShareIpBlockStore {
  list(tenantId: string): Promise<readonly ShareIpBlockRow[]>;
  create(tenantId: string, input: ShareIpBlockInput): Promise<ShareIpBlockCreateResult>;
  release(tenantId: string, blockId: string): Promise<boolean>;
  /** Whether any active block for the tenant refuses this canonical IP key. */
  isBlocked(tenantId: string, clientIpKey: string): Promise<boolean>;
}

/** `release_at` NULL means "no expiry"; an expired block stays in the table but is inert. */
function activeNow() {
  return sql`(${shareIpBlocks.releaseAt} IS NULL OR ${shareIpBlocks.releaseAt} > now())`;
}

export class DrizzleShareIpBlockStore implements ShareIpBlockStore {
  constructor(private readonly db: LianRouterDatabase) {}

  async list(tenantId: string): Promise<readonly ShareIpBlockRow[]> {
    const rows = await this.db
      .select({
        id: shareIpBlocks.id,
        ip: shareIpBlocks.blockedClientIp,
        ipKey: shareIpBlocks.blockedClientIpKey,
        label: apiKeys.label,
        reason: shareIpBlocks.reason,
        createdAt: shareIpBlocks.createdAt,
        releaseAt: shareIpBlocks.releaseAt,
      })
      .from(shareIpBlocks)
      .leftJoin(apiKeys, eq(apiKeys.id, shareIpBlocks.revokedChildKeyId))
      .where(
        and(eq(shareIpBlocks.tenantId, tenantId), isNull(shareIpBlocks.releasedAt), activeNow()),
      )
      .orderBy(desc(shareIpBlocks.createdAt))
      .limit(200);
    return rows.map((row) => ({
      id: row.id,
      ip: row.ip,
      ipKey: row.ipKey,
      label: row.label ?? null,
      reason: row.reason ?? null,
      createdAt: row.createdAt.toISOString(),
      releaseAt: row.releaseAt === null ? null : row.releaseAt.toISOString(),
    }));
  }

  async create(tenantId: string, input: ShareIpBlockInput): Promise<ShareIpBlockCreateResult> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: shareIpBlocks.id })
        .from(shareIpBlocks)
        .where(
          and(
            eq(shareIpBlocks.tenantId, tenantId),
            eq(shareIpBlocks.blockedClientIpKey, input.ipKey),
            isNull(shareIpBlocks.releasedAt),
            activeNow(),
          ),
        )
        .limit(1);

      let blockId = existing?.id;
      if (blockId === undefined) {
        const [inserted] = await tx
          .insert(shareIpBlocks)
          .values({
            tenantId,
            blockedClientIp: input.ip,
            blockedClientIpKey: input.ipKey,
            revokedChildKeyId: input.childKeyId ?? null,
            reason: input.reason ?? null,
            releaseAt: input.releaseAt ?? null,
          })
          .returning({ id: shareIpBlocks.id });
        if (inserted === undefined) throw new Error("share IP-block insert returned no row");
        blockId = inserted.id;
      }

      // A block means "this address may not hold shared access": revoke every
      // live child key it owns in the same step. Exact keys match through the
      // indexed column; range keys need the candidate rows.
      const candidates = await tx
        .select({ id: apiKeys.id, ipKey: apiKeys.issuedClientIpKey })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.tenantId, tenantId),
            sql`${apiKeys.parentKeyId} IS NOT NULL`,
            isNull(apiKeys.revokedAt),
            sql`${apiKeys.issuedClientIpKey} IS NOT NULL`,
          ),
        );
      const revokedIds = candidates
        .filter((row) => row.ipKey !== null && blockKeyMatchesClient(input.ipKey, row.ipKey))
        .map((row) => row.id);
      if (revokedIds.length > 0) {
        await tx
          .update(apiKeys)
          .set({ revokedAt: new Date() })
          .where(and(eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt), inArray(apiKeys.id, revokedIds)));
      }

      return { id: blockId, ipKey: input.ipKey, revoked: revokedIds };
    });
  }

  async release(tenantId: string, blockId: string): Promise<boolean> {
    const released = await this.db
      .update(shareIpBlocks)
      .set({ releasedAt: new Date() })
      .where(
        and(
          eq(shareIpBlocks.id, blockId),
          eq(shareIpBlocks.tenantId, tenantId),
          isNull(shareIpBlocks.releasedAt),
        ),
      )
      .returning({ id: shareIpBlocks.id });
    return released.length > 0;
  }

  async isBlocked(tenantId: string, clientIpKey: string): Promise<boolean> {
    const rows = await this.db
      .select({ ipKey: shareIpBlocks.blockedClientIpKey })
      .from(shareIpBlocks)
      .where(
        and(eq(shareIpBlocks.tenantId, tenantId), isNull(shareIpBlocks.releasedAt), activeNow()),
      );
    return rows.some((row) => blockKeyMatchesClient(row.ipKey, clientIpKey));
  }
}
