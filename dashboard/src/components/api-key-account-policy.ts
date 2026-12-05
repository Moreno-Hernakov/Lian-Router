import type { ApiKeyAccountOption } from "../lib/contracts";

export function retainSelectedAccountOptions(rows: readonly ApiKeyAccountOption[], ids: readonly string[]): readonly ApiKeyAccountOption[] {
  const known = new Set(rows.map(row => row.id));
  return [...rows, ...ids.filter(id => !known.has(id)).map((id): ApiKeyAccountOption => ({
    id, providerId: "unknown", label: "Unavailable selected account", tenantId: null,
    vendorSessionId: null, vendorSessionLabel: null, vendorKeyId: null, vendorGroupId: null,
    vendorGroupName: null, modelIds: [], status: "deleted", cooldownUntil: null,
    isPrimary: false, selectable: false, disabledReason: "account_deleted",
  }))];
}

export function accountSelectionErrors(rows: readonly ApiKeyAccountOption[], ids: readonly string[], primary: string | null): Record<string, string> {
  const errors: Record<string, string> = {};
  if (ids.length === 0) errors.selection = "Select at least one API key, or explicitly choose all authorized accounts.";
  const selected = new Set(ids);
  const groups = new Map<string, string[]>();
  const sessions = new Set<string>();
  for (const row of rows) {
    if (!selected.has(row.id)) continue;
    if (!row.selectable) errors[row.id] = "This selected key is unavailable. Remove it or refresh its metadata before changing the policy.";
    if (row.providerId !== "xingchi") continue;
    if (row.vendorSessionId) sessions.add(row.vendorSessionId);
    if (!row.vendorSessionId || !row.vendorGroupId || !row.vendorKeyId) {
      errors[row.id] = "Vendor group metadata is unknown. Refresh metadata for this account before selecting this key.";
      continue;
    }
    const group = JSON.stringify([row.vendorSessionId, row.vendorGroupId]);
    const members = groups.get(group) ?? [];
    members.push(row.id);
    groups.set(group, members);
  }
  for (const members of groups.values()) {
    if (members.length > 1) for (const id of members) errors[id] = "Select only one key per vendor group within this account.";
  }
  for (const id of ids) if (!rows.some(row => row.id === id)) errors[id] = "This selected key is unavailable.";
  if (primary !== null && !sessions.has(primary)) errors.primary = "The primary vendor account must contain a selected key.";
  return errors;
}
