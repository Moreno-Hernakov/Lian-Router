import type { ProviderAccountResponse } from "../../lib/contracts";
import type { XingchiVendorSessionResponse } from "../../lib/hooks/quota";

/** Display membership is an exact saved foreign-key join, never an email guess. */
export function groupXingchiVendorAccounts(
  sessions: readonly XingchiVendorSessionResponse[],
  accounts: readonly ProviderAccountResponse[],
) {
  const bySession = new Map<string, ProviderAccountResponse[]>();
  for (const session of sessions) bySession.set(session.id, []);
  const unlinked: ProviderAccountResponse[] = [];
  for (const account of accounts) {
    const group = account.vendorSessionId ? bySession.get(account.vendorSessionId) : undefined;
    if (group) group.push(account);
    else unlinked.push(account);
  }
  return { bySession, unlinked };
}
