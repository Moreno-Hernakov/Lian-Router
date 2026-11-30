// Console surface for blocked shared-access addresses: HTTP routes.
//
// A block is tenant-scoped: an operator refuses an address (or a CIDR range)
// shared access without touching other tenants. Blocking also revokes the live
// child keys issued to that address, which is what makes the block effective
// at invocation time; enrollment is refused by the share router from the same
// store.

import { Elysia, t } from "elysia";
import { ConsoleDomainError, errorResponse, requireTenantScope } from "../../shared/errors";
import type { AuditSink } from "../audit/contracts";
import type { ConsoleAccessResolver } from "../../auth/access";
import type { ShareIpBlockStore } from "../../../persistence/share-block-store";
import { canonicalBlockTarget } from "../../../security/ip-boundary";

export interface ShareBlockRoutesConfig {
  readonly store: ShareIpBlockStore;
  readonly accessResolver: ConsoleAccessResolver;
  readonly auditSink?: AuditSink | undefined;
}

const createBody = t.Object({
  ip: t.String({ minLength: 1, maxLength: 64 }),
  reason: t.Optional(t.String({ maxLength: 240 })),
  releaseAt: t.Optional(t.Union([t.String({ minLength: 1 }), t.Null()])),
});

const releaseBody = t.Object({
  id: t.String({ minLength: 1, maxLength: 64 }),
});

function parseReleaseAt(value: string | null | undefined): Date | null {
  if (value === null || value === undefined || value.length === 0) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ConsoleDomainError("invalid_release_at", 400, "releaseAt must be an ISO timestamp");
  }
  return parsed;
}

export function createShareBlockRoutes(config: ShareBlockRoutesConfig): Elysia {
  return new Elysia({ prefix: "/share-blocks" })
    .get("/", async ({ request, set }) => {
      try {
        const access = requireTenantScope(config.accessResolver(request), "dashboard:read");
        return { blocks: await config.store.list(access.tenantId) };
      } catch (error) {
        return errorResponse(error, set, "Blocked-address read failed");
      }
    })
    .post("/", { body: createBody }, async ({ request, body, set }) => {
      try {
        const access = requireTenantScope(config.accessResolver(request), "dashboard:write");
        const target = canonicalBlockTarget(body.ip);
        if (target === undefined) {
          throw new ConsoleDomainError(
            "invalid_block_target",
            422,
            "Enter an IP address or CIDR range (for example 203.0.113.9 or 203.0.113.0/24)",
          );
        }
        const releaseAt = parseReleaseAt(body.releaseAt);
        const reason = body.reason?.trim();
        const result = await config.store.create(access.tenantId, {
          ip: target.ip,
          ipKey: target.ipKey,
          reason: reason === undefined || reason.length === 0 ? null : reason,
          releaseAt,
        });
        await config.auditSink?.record({
          access,
          action: "share_block.created",
          target: target.ipKey,
          detail: { ip: target.ip, revoked: result.revoked },
        });
        const rows = await config.store.list(access.tenantId);
        const block = rows.find((entry) => entry.id === result.id);
        set.status = 201;
        return {
          block: block ?? {
            id: result.id,
            ip: target.ip,
            ipKey: result.ipKey,
            label: null,
            reason: reason === undefined || reason.length === 0 ? null : reason,
            createdAt: new Date().toISOString(),
            releaseAt: releaseAt === null ? null : releaseAt.toISOString(),
          },
          revoked: result.revoked,
        };
      } catch (error) {
        return errorResponse(error, set, "Blocked-address write failed");
      }
    })
    .delete("/", { body: releaseBody }, async ({ request, body, set }) => {
      try {
        const access = requireTenantScope(config.accessResolver(request), "dashboard:write");
        const released = await config.store.release(access.tenantId, body.id);
        if (!released) {
          throw new ConsoleDomainError("block_not_found", 404, "No active block with that id");
        }
        await config.auditSink?.record({
          access,
          action: "share_block.released",
          target: body.id,
        });
        return { success: true };
      } catch (error) {
        return errorResponse(error, set, "Blocked-address release failed");
      }
    }) as unknown as Elysia;
}
