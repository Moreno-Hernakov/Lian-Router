import { and, eq, inArray, sql } from "drizzle-orm";
import type { LianRouterDatabase } from "../../../persistence/postgres";
import { providerAccounts, providers, xingchiVendorSessions } from "../../../persistence/schema";
import { globalOrOwnedBy } from "../../../persistence/tenant-scope";
import { accountCatalogModelIds } from "../../../providers/discovery/account-catalog";
import { ConsoleDomainError } from "../../shared/errors";

/** Owner-only metadata. Never carries credential material or vendor session tokens. */
export interface ApiKeyAccountOption {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  readonly tenantId: string | null;
  readonly vendorSessionId: string | null;
  readonly vendorSessionLabel: string | null;
  readonly vendorKeyId: string | null;
  readonly vendorGroupId: string | null;
  readonly vendorGroupName: string | null;
  readonly modelIds: readonly string[];
  readonly status: string;
  readonly cooldownUntil: string | null;
  readonly isPrimary: boolean;
  readonly selectable: boolean;
  readonly disabledReason: string | null;
}
export interface ApiKeyVendorAccountOption { readonly id: string; readonly label: string; readonly status: "connected" | "needs_login"; }
export interface ApiKeyAccountOptionsResponse { readonly accounts: readonly ApiKeyAccountOption[]; readonly vendorAccounts: readonly ApiKeyVendorAccountOption[]; }
export interface AccountMetadataRefreshResult { readonly updated: number; readonly unmatched: number; readonly unavailable: number; readonly routingRefreshWarning?: boolean; }
export interface ApiKeyAccountOptions { list(tenantId: string, providerIds?: readonly string[]): Promise<readonly ApiKeyAccountOption[]>; listVendorAccounts(tenantId: string): Promise<readonly ApiKeyVendorAccountOption[]>; }

export class DrizzleApiKeyAccountOptions implements ApiKeyAccountOptions {
  constructor(private readonly db: LianRouterDatabase) {}
  async listVendorAccounts(tenantId: string): Promise<readonly ApiKeyVendorAccountOption[]> {
    const rows = await this.db.select({ id: xingchiVendorSessions.id, label: xingchiVendorSessions.email, expiresAt: xingchiVendorSessions.accessExpiresAt })
      .from(xingchiVendorSessions).where(eq(xingchiVendorSessions.tenantId, tenantId)).orderBy(xingchiVendorSessions.connectedAt, xingchiVendorSessions.id);
    return rows.map(row => ({ id: row.id, label: row.label, status: row.expiresAt !== null && row.expiresAt.getTime() > Date.now() ? "connected" : "needs_login" }));
  }
  async list(tenantId: string, providerIds?: readonly string[]): Promise<readonly ApiKeyAccountOption[]> {
    const rows = await this.db.select({
      id: providerAccounts.id, providerId: providerAccounts.providerId, label: providerAccounts.label,
      tenantId: providerAccounts.tenantId, vendorSessionId: xingchiVendorSessions.id,
      vendorSessionLabel: xingchiVendorSessions.email, vendorKeyId: providerAccounts.vendorKeyId,
      vendorGroupId: providerAccounts.vendorGroupId, vendorGroupName: providerAccounts.vendorGroupName,
      modelCatalog: providerAccounts.modelCatalog, status: providerAccounts.status,
      cooldownUntil: providerAccounts.cooldownUntil, isPrimary: providerAccounts.isPrimary,
      credentialKind: providerAccounts.credentialKind,
      hasCredential: sql<boolean>`${providerAccounts.credentialCiphertext} IS NOT NULL`,
      providerEnabled: providers.enabled,
    }).from(providerAccounts).innerJoin(providers, eq(providers.id, providerAccounts.providerId))
      .leftJoin(xingchiVendorSessions, and(eq(xingchiVendorSessions.id, providerAccounts.vendorSessionId), eq(xingchiVendorSessions.tenantId, tenantId)))
      .where(and(globalOrOwnedBy(providerAccounts.tenantId, tenantId), globalOrOwnedBy(providers.tenantId, tenantId), providerIds?.length ? inArray(providerAccounts.providerId, providerIds) : undefined))
      .orderBy(providerAccounts.providerId, providerAccounts.createdAt, providerAccounts.id);
    return rows.map(row => {
      let disabledReason: string | null = !row.providerEnabled ? "provider_disabled" : row.status !== "active" ? `account_${row.status}` : !row.hasCredential && row.credentialKind !== "none" ? "credential_missing" : null;
      if (row.providerId === "xingchi" && disabledReason === null) {
        disabledReason = row.tenantId !== tenantId || !row.vendorSessionId || !row.vendorSessionLabel ? "vendor_session_unknown" : !row.vendorKeyId || !row.vendorGroupId ? "vendor_group_unknown" : row.credentialKind !== "api_key" ? "credential_kind_unsupported" : null;
      }
      return { id: row.id, providerId: row.providerId, label: row.label, tenantId: row.tenantId,
        vendorSessionId: row.vendorSessionId, vendorSessionLabel: row.vendorSessionLabel,
        vendorKeyId: row.providerId === "xingchi" && row.tenantId === tenantId && row.vendorSessionId ? row.vendorKeyId : null,
        vendorGroupId: row.providerId === "xingchi" && row.tenantId === tenantId && row.vendorSessionId ? row.vendorGroupId : null,
        vendorGroupName: row.providerId === "xingchi" && row.tenantId === tenantId && row.vendorSessionId ? row.vendorGroupName : null,
        modelIds: accountCatalogModelIds(row.modelCatalog), status: row.status,
        cooldownUntil: row.cooldownUntil?.toISOString() ?? null, isPrimary: row.isPrimary,
        selectable: disabledReason === null, disabledReason };
    });
  }
}

/** Resolve submitted IDs against the tenant roster, never client-supplied group claims. */
export async function validateAccountPolicy(lookup: ApiKeyAccountOptions | undefined, tenantId: string, ids: readonly string[] | null, primary: string | null, providers?: readonly string[]): Promise<void> {
  if (ids === null) {
    if (primary !== null) throw new ConsoleDomainError("invalid_primary_account", 400, "A primary vendor account requires selected leaf keys");
    return;
  }
  if (!Array.isArray(ids) || ids.length > 10_000 || ids.some(id => typeof id !== "string" || id.length === 0 || id.length > 128) || new Set(ids).size !== ids.length)
    throw new ConsoleDomainError("invalid_account_selection", 400, "Choose distinct valid account IDs");
  if (!lookup) throw new ConsoleDomainError("account_selection_unavailable", 503, "Account selection is unavailable");
  const rows = new Map((await lookup.list(tenantId)).map(row => [row.id, row]));
  const groups = new Set<string>();
  const sessions = new Set<string>();
  for (const id of ids) {
    const row = rows.get(id);
    if (!row || !row.selectable || (row.tenantId !== null && row.tenantId !== tenantId))
      throw new ConsoleDomainError("invalid_account_selection", 400, "A selected account is unavailable; refresh the account list");
    if (providers?.length && !providers.includes(row.providerId))
      throw new ConsoleDomainError("invalid_account_selection", 400, "A selected account is excluded by the provider policy");
    if (row.providerId !== "xingchi") continue;
    if (row.tenantId !== tenantId || !row.vendorSessionId || !row.vendorKeyId || !row.vendorGroupId)
      throw new ConsoleDomainError("invalid_account_selection", 400, "Refresh the selected Xingchi account's vendor group metadata");
    const group = JSON.stringify([row.vendorSessionId, row.vendorGroupId]);
    if (groups.has(group)) throw new ConsoleDomainError("duplicate_vendor_group", 400, "Select only one key from each vendor group within an account");
    groups.add(group);
    sessions.add(row.vendorSessionId);
  }
  if (primary !== null && !sessions.has(primary)) throw new ConsoleDomainError("invalid_primary_account", 400, "The primary vendor account must contain a selected key");
}

export function missingAccountOption(id: string): ApiKeyAccountOption {
  return { id, providerId: "unknown", label: "Unavailable selected account", tenantId: null, vendorSessionId: null, vendorSessionLabel: null, vendorKeyId: null, vendorGroupId: null, vendorGroupName: null, modelIds: [], status: "deleted", cooldownUntil: null, isPrimary: false, selectable: false, disabledReason: "account_deleted" };
}
