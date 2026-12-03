export interface XingchiLegacyAccountBinding {
  readonly tenantId: string | null;
  readonly vendorSessionId: string | null;
  readonly email: string | null;
}

/** Only explicit stored email bindings grant legacy access; labels never do. */
export function ownedXingchiLegacyEmails(
  rows: readonly XingchiLegacyAccountBinding[],
  enabledTenantIds: ReadonlySet<string>,
): readonly string[] {
  const emails = new Set<string>();
  for (const row of rows) {
    if (row.tenantId === null || !enabledTenantIds.has(row.tenantId) || row.vendorSessionId !== null || row.email === null) continue;
    const email = row.email.trim().toLowerCase();
    if (email.length > 0) emails.add(email);
  }
  return [...emails];
}

/** Refreshes only the pre-authorized addresses, never a host file's target list. */
export async function refreshOwnedXingchiLegacySessions<T>(
  rows: readonly XingchiLegacyAccountBinding[],
  enabledTenantIds: ReadonlySet<string>,
  refresh: (email: string) => Promise<T>,
): Promise<readonly T[]> {
  return Promise.all(ownedXingchiLegacyEmails(rows, enabledTenantIds).map(refresh));
}
