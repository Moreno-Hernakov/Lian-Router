/**
 * Per-account model catalogs.
 *
 * A vendor can sell several API keys under one login, each belonging to a
 * group that serves its own model set (`/v1/models` answers per key). The
 * provider-level `models` table is the union of everything any account can
 * serve; this module defines the per-credential slice routing uses as an
 * eligibility gate.
 *
 * Stored shape (jsonb on `provider_accounts.model_catalog`):
 * `[{ modelId, endpointPath, wireFamily, syncedAt }]`.
 *
 * An **empty** catalog means "never synced" and is deliberately treated as
 * "serves every provider model": an upgrade must not silently take accounts
 * that predate the column out of rotation.
 */
import type { WireFamily } from "../../transport/canonical-model";
import { WIRE_FAMILIES } from "../../transport/canonical-model";

export interface AccountModelCatalogEntry {
  readonly modelId: string;
  readonly endpointPath: string;
  readonly wireFamily: WireFamily;
  readonly syncedAt: string;
}

const WIRE_FAMILY_SET = new Set<string>(WIRE_FAMILIES);

/**
 * Normalizes the jsonb column into entries, dropping anything malformed.
 *
 * Rows are written by this codebase, but the column is operator-editable and
 * survives migrations, so a truncated write must degrade to "unknown" rather
 * than throw inside a routing snapshot build.
 */
export function parseAccountModelCatalog(raw: unknown): AccountModelCatalogEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: AccountModelCatalogEntry[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const modelId = typeof record["modelId"] === "string" ? record["modelId"] : "";
    if (modelId.length === 0) continue;
    const wireFamily =
      typeof record["wireFamily"] === "string" && WIRE_FAMILY_SET.has(record["wireFamily"])
        ? (record["wireFamily"] as WireFamily)
        : "chat";
    entries.push({
      modelId,
      endpointPath: typeof record["endpointPath"] === "string" ? record["endpointPath"] : "",
      wireFamily,
      syncedAt: typeof record["syncedAt"] === "string" ? record["syncedAt"] : "",
    });
  }
  return entries;
}

/**
 * Whether an account may be dialed for `modelId`.
 *
 * Empty (or unparseable) catalogs stay eligible: the gate only excludes an
 * account whose catalog proves the key does not serve the model. That is the
 * back-compat rule, and it is also what keeps a provider with no per-account
 * sync at all (every account catalog empty) behaving exactly as before.
 */
export function accountServesModel(raw: unknown, modelId: string): boolean {
  const entries = parseAccountModelCatalog(raw);
  if (entries.length === 0) return true;
  return entries.some((entry) => entry.modelId === modelId);
}

/** The deduplicated model ids an account lists. */
export function accountCatalogModelIds(raw: unknown): string[] {
  return [...new Set(parseAccountModelCatalog(raw).map((entry) => entry.modelId))];
}
