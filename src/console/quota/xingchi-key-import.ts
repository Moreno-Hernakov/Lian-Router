import type { XingchiKeyCreationDependencies } from "./xingchi-key-creation";
import type { XingchiKeyImportRequest, XingchiKeyImportResponse, XingchiKeyImportResult, XingchiVendorKeyListResponse } from "./xingchi-key-creation-contracts";
import { ConsoleDomainError } from "../shared/errors";
import type { AccessDecision } from "../../security/access-control";
import { normalizeXingchiVendorId, sanitizeXingchiVendorGroupName, type CreateProviderAccountRequest, type XingchiKeyMetadata } from "../providers/catalog/contracts";

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const IMPORT_SECRET_PATTERN = /^sk-[A-Za-z0-9_-]{20,512}$/;
const API = "https://xingchiapi.com/api/v1/keys";
const importing = new Set<string>();
export function isXingchiKeyImportBusy(tenantId:string,sessionId:string):boolean{return importing.has(JSON.stringify([tenantId,sessionId]));}
export function lockXingchiSession(tenantId:string,sessionId:string):boolean {
  const key=JSON.stringify([tenantId,sessionId]);
  if(importing.has(key)||importing.size>=100)return false;
  importing.add(key);return true;
}
export function unlockXingchiSession(tenantId:string,sessionId:string):void {importing.delete(JSON.stringify([tenantId,sessionId]));}

interface ImportCandidate {
  readonly id: string;
  readonly name: string;
  readonly secret: string | null;
  readonly groupId: string | null;
  readonly groupName: string | null;
}

interface ImportPage {
  readonly candidates: ImportCandidate[];
  readonly pages: number | undefined;
}

function fullSecret(value: unknown): string | null {
  if (typeof value !== "string" || !IMPORT_SECRET_PATTERN.test(value) || /masked|redacted|hidden|truncated/i.test(value) || /[*•…]/.test(value) || value.includes("...")) return null;
  return value;
}

/** Only canonical, non-conflicting official IDs may become persisted authorization metadata. */
function groupIdentity(row: Record<string, unknown>): { readonly groupId: string | null; readonly groupName: string | null } {
  const nested = row.group && typeof row.group === "object" && !Array.isArray(row.group) ? row.group as Record<string, unknown> : undefined;
  const rawIds = [row.group_id, row.groupId, nested?.id].filter((id) => id != null);
  const ids = rawIds.map(normalizeXingchiVendorId);
  const groupId = ids.length > 0 && ids.every((id) => id !== null && id === ids[0]) ? ids[0]! : null;
  const nestedGroup = row.group;
  const nestedGroups = row.groups;
  const rawName = row.group_name ?? row.groupName
    ?? (nestedGroup && typeof nestedGroup === "object" && !Array.isArray(nestedGroup) ? (nestedGroup as Record<string, unknown>).name : undefined)
    ?? (nestedGroups && typeof nestedGroups === "object" && !Array.isArray(nestedGroups) ? (nestedGroups as Record<string, unknown>).name : undefined);
  const groupName = sanitizeXingchiVendorGroupName(rawName, fullSecret(row.key) ?? fullSecret(row.api_key) ?? undefined);
  return { groupId, groupName };
}

function parsePage(raw: unknown): ImportPage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid vendor key list");
  const envelope = raw as Record<string, unknown>;
  if (envelope.code !== undefined && envelope.code !== 0) throw new Error("Vendor key listing rejected");
  const data = envelope.data ?? envelope;
  const container = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  const rows = Array.isArray(data) ? data : container?.items ?? container?.keys;
  if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new Error("Invalid vendor key page");
  const candidates = rows.map((rawRow): ImportCandidate => {
    if (!rawRow || typeof rawRow !== "object" || Array.isArray(rawRow)) throw new Error("Invalid vendor key");
    const row = rawRow as Record<string, unknown>;
    const id = normalizeXingchiVendorId(row.id);
    if (id === null) throw new Error("Invalid vendor key identity");
    const secret = fullSecret(row.key) ?? fullSecret(row.api_key);
    const name = typeof row.name === "string" && row.name.trim().length > 0 && row.name.length <= 100 && !/[\x00-\x1f\x7f]/.test(row.name) && !row.name.includes(String(row.key ?? "\0")) && !row.name.includes(String(row.api_key ?? "\0")) ? row.name.trim() : "Imported Xingchi key";
    const { groupId, groupName } = groupIdentity(row);
    return { id, name, secret, groupId, groupName };
  });
  const page = container?.page;
  const pages = container?.pages;
  if (page !== undefined && (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > MAX_PAGES)) throw new Error("Invalid vendor page cursor");
  if (pages !== undefined && (typeof pages !== "number" || !Number.isInteger(pages) || pages < 0 || pages > MAX_PAGES)) throw new Error("Vendor pagination exceeds the import limit");
  return { candidates, pages: typeof pages === "number" ? pages : undefined };
}

export function validateXingchiKeyImportRequest(value: unknown): XingchiKeyImportRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConsoleDomainError("invalid_request", 400, "Select at least one key to import");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 1 || !Array.isArray(input.keyIds) || input.keyIds.length === 0 || input.keyIds.length > PAGE_SIZE * MAX_PAGES || input.keyIds.some((id) => typeof id !== "string" || id.length === 0 || id.length > 128 || /[\x00-\x20\x7f]/.test(id))) throw new ConsoleDomainError("invalid_request", 400, "Select between 1 and 2000 valid key IDs");
  const ids = input.keyIds as string[];
  if (new Set(ids).size !== ids.length) throw new ConsoleDomainError("invalid_request", 400, "Select each key only once");
  return { keyIds: ids };
}

/** Reads only the selected tenant's official vendor listing; secrets stay server-side. */
async function readCandidates(deps: XingchiKeyCreationDependencies, tenantId: string, sessionId: string): Promise<ImportCandidate[]> {
  const identities = await deps.vendorSessions.list(tenantId);
  if (!identities.some((identity) => identity.id === sessionId)) throw new ConsoleDomainError("not_found", 404, "Vendor session not found");
  const token = await deps.vendorSessions.usableToken(tenantId, sessionId, deps.fetcher ?? fetch);
  if (token === null) throw new ConsoleDomainError("needs_login", 409, "Sign in to this vendor account again");
  const provider = await deps.providerCatalog?.get(tenantId, "xingchi");
  if (deps.providerCatalog && (!provider || !provider.enabled || (provider.baseUrl !== undefined && !["https://xingchiapi.com", "https://api.xingchiapi.com/v1"].includes(provider.baseUrl.replace(/\/$/, ""))))) throw new ConsoleDomainError("provider_unavailable", 409, "Xingchi must use its official inference endpoint");
  const candidates: ImportCandidate[] = [];
  const seenIds = new Set<string>();
  let previousCursor = "";
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      let response: Response;
      try { response = await (deps.fetcher ?? fetch)(`${API}?page=${page}&page_size=${PAGE_SIZE}`, { method: "GET", headers: { authorization: `Bearer ${token.access}`, accept: "application/json" }, signal: AbortSignal.timeout(15_000) }); }
      catch { throw new ConsoleDomainError("vendor_network", 502, "The vendor key list request could not be completed. Retry the import."); }
      if (response.status === 401 || response.status === 403) throw new ConsoleDomainError("vendor_auth", 409, "The vendor rejected this saved session. Reconnect the account.");
      if (!response.ok) throw new ConsoleDomainError("vendor_key_list_failed", 502, "The vendor key list is temporarily unavailable.");
      let parsed: ImportPage;
      try { parsed = parsePage(await response.json()); }
      catch { throw new ConsoleDomainError("vendor_list_schema", 502, "The vendor key list response is not supported. No keys were imported."); }
      if (parsed.candidates.length === 0) {
        if (parsed.pages !== undefined && page < parsed.pages) throw new Error("Empty nonterminal page");
        break;
      }
      const cursor = parsed.candidates.at(-1)!.id;
      if (page > 1 && cursor === previousCursor) throw new Error("Repeated vendor page");
      previousCursor = cursor;
      for (const candidate of parsed.candidates) {
        if (seenIds.has(candidate.id)) throw new Error("Repeated vendor key");
        seenIds.add(candidate.id);
        candidates.push(candidate);
      }
      if (parsed.pages !== undefined ? page >= parsed.pages : parsed.candidates.length < PAGE_SIZE) break;
      if (page === MAX_PAGES) throw new Error("Vendor page limit");
    }
  } catch (error) {
    if (error instanceof ConsoleDomainError) throw error;
    throw new ConsoleDomainError("vendor_key_list_failed", 502, "The vendor key list could not be read safely; no keys were imported");
  }
  const secrets = candidates.flatMap((candidate) => candidate.secret === null ? [] : [candidate.secret]);
  return candidates.map((candidate) => ({
    ...candidate,
    name: secrets.some((secret) => candidate.name.includes(secret)) || /sk-[A-Za-z0-9_-]{12,}|Bearer\s+\S+/i.test(candidate.name) ? "Imported Xingchi key" : candidate.name,
    groupName: candidate.groupName !== null && !secrets.some((secret) => candidate.groupName!.includes(secret)) ? candidate.groupName : null,
  }));
}

export async function listXingchiImportCandidates(deps: XingchiKeyCreationDependencies, tenantId: string, sessionId: string): Promise<XingchiVendorKeyListResponse> {
  if (!lockXingchiSession(tenantId, sessionId)) throw new ConsoleDomainError("import_busy", 409, "A session operation is already running");
  try {
    const candidates = await readCandidates(deps, tenantId, sessionId);
    return { keys: candidates.map((candidate) => ({ id: candidate.id, name: candidate.name, importable: candidate.secret !== null, groupId: candidate.groupId, groupName: candidate.groupName })) };
  } finally { unlockXingchiSession(tenantId, sessionId); }
}

/** Re-fetches at submit and imports only explicitly selected, validated vendor IDs. */
export async function importXingchiKeys(deps: XingchiKeyCreationDependencies, tenantId: string, sessionId: string, access: AccessDecision, selection: XingchiKeyImportRequest): Promise<XingchiKeyImportResponse> {
  const requested = validateXingchiKeyImportRequest(selection);
  if (!lockXingchiSession(tenantId, sessionId)) throw new ConsoleDomainError("import_busy", 409, "A session operation is already running");
  try {
    const candidates = await readCandidates(deps, tenantId, sessionId);
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    if (requested.keyIds.some((id) => !byId.has(id))) throw new ConsoleDomainError("invalid_key_selection", 400, "A selected key is no longer available. Refresh the list and select again.");
    const results: XingchiKeyImportResult[] = [];
    let imported = 0, duplicates = 0, unavailable = 0, failed = 0;
    let metadataUpdated = false;
    for (const id of requested.keyIds) {
      const candidate = byId.get(id)!;
      const name = candidate.name;
      if (candidate.secret === null) { unavailable++; results.push({ name, status: "unavailable" }); continue; }
      try {
        const input: CreateProviderAccountRequest = { label: name, credentialKind: "api_key", secret: candidate.secret, vendorSessionId: sessionId, ...candidateMetadata(candidate) };
        const account = deps.providerAccounts.createXingchiKeyAccount
          ? await deps.providerAccounts.createXingchiKeyAccount(tenantId, input)
          : await deps.providerAccounts.createAccount(tenantId, "xingchi", input);
        try { await deps.auditRecorder?.record({ access, action: "xingchi_keys_imported", target: account.id, detail: { vendorSessionId: sessionId } }); }
        catch { /* A failed audit cannot undo a durable import. */ }
        imported++; results.push({ name, status: "imported" });
      } catch (error) {
        if (error instanceof ConsoleDomainError && error.code === "provider_account_duplicate" && error.status === 409) {
          try {
            const reconciled = await deps.providerAccounts.reconcileXingchiKeyMetadata?.(tenantId, sessionId, { secret: candidate.secret, ...candidateMetadata(candidate) });
            if (reconciled === "updated") metadataUpdated = true;
            duplicates++; results.push({ name, status: "duplicate" });
          } catch { failed++; results.push({ name, status: "failed" }); }
        }
        else { failed++; results.push({ name, status: "failed" }); }
      }
    }
    let routingRefreshWarning = false;
    if (imported > 0 || metadataUpdated) {
      // Discovery runs before the snapshot invalidation so the rebuilt route
      // snapshot already carries the new catalog rows. A discovery failure is
      // not an import failure: the credential is saved either way, and the
      // operator can still press "Fetch models".
      if (imported > 0) {
        try { await deps.syncProviderModels?.(tenantId, "xingchi"); }
        catch { routingRefreshWarning = true; }
      }
      try { await deps.snapshotInvalidator?.invalidate(); } catch { routingRefreshWarning = true; }
    }
    return { imported, duplicates, unavailable, failed, results, ...(routingRefreshWarning ? { routingRefreshWarning: true } : {}) };
  } finally { unlockXingchiSession(tenantId, sessionId); }
}

function candidateMetadata(candidate: ImportCandidate): XingchiKeyMetadata {
  return { vendorKeyId: candidate.id, vendorGroupId: candidate.groupId, vendorGroupName: candidate.groupId === null ? null : candidate.groupName };
}

export interface XingchiKeyMetadataRefreshResult {
  readonly updated: number;
  readonly unmatched: number;
  readonly unavailable: number;
  readonly routingRefreshWarning?: boolean;
}

/** Explicit control-plane action only; never creates leaves or matches labels/emails. */
export async function refreshXingchiKeyMetadata(deps: XingchiKeyCreationDependencies, tenantId: string, sessionId: string): Promise<XingchiKeyMetadataRefreshResult> {
  if (!lockXingchiSession(tenantId, sessionId)) throw new ConsoleDomainError("import_busy", 409, "A session operation is already running");
  try {
    const candidates = await readCandidates(deps, tenantId, sessionId);
    if (!deps.providerAccounts.reconcileXingchiKeyMetadata) throw new ConsoleDomainError("metadata_refresh_unavailable", 503, "Vendor metadata refresh is unavailable");
    let updated = 0, unmatched = 0, unavailable = 0;
    let routingRefreshWarning = false;
    try {
      for (const candidate of candidates) {
        if (candidate.secret === null) { unavailable++; continue; }
        const status = await deps.providerAccounts.reconcileXingchiKeyMetadata(tenantId, sessionId, { secret: candidate.secret, ...candidateMetadata(candidate) });
        if (status === "updated") updated++;
        else if (status === "unmatched") unmatched++;
      }
    } finally {
      if (updated > 0) { try { await deps.snapshotInvalidator?.invalidate(); } catch { routingRefreshWarning = true; } }
    }
    return { updated, unmatched, unavailable, ...(routingRefreshWarning ? { routingRefreshWarning: true } : {}) };
  } finally { unlockXingchiSession(tenantId, sessionId); }
}
