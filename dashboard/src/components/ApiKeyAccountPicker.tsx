import { useEffect, useState, type ReactNode } from "react";
import type { ApiKeyAccountOption, ApiKeyVendorAccountOption } from "../lib/contracts";
import { Button } from "./ui/button";

const DISABLED_REASONS: Readonly<Record<string, string>> = {
  provider_disabled: "Provider is disabled", account_disabled: "Key is disabled", account_cooldown: "Key is cooling down",
  account_degraded: "Key is degraded", account_deleted: "Saved key is no longer available", credential_missing: "Credential is unavailable",
  vendor_session_unknown: "Link this key to a saved vendor account first", vendor_group_unknown: "Vendor group metadata is unknown; refresh this account",
  credential_kind_unsupported: "This credential kind cannot be selected",
};

export function ApiKeyAccountPicker({ accounts: roster, vendorAccounts: vendorRoster, providerIds = [], loading = false, selected, primary, restricted, busy, errors, onSelect, onPrimary, onRefresh, refreshingSession, onIncompleteChange }: {
  readonly accounts: readonly ApiKeyAccountOption[];
  readonly vendorAccounts: readonly ApiKeyVendorAccountOption[];
  readonly providerIds?: readonly string[];
  readonly loading?: boolean;
  readonly selected: readonly string[];
  readonly primary: string | null;
  readonly restricted: boolean;
  readonly busy: boolean;
  readonly errors: Readonly<Record<string, string>>;
  readonly onSelect: (ids: string[]) => void;
  readonly onPrimary: (session: string | null) => void;
  readonly onRefresh: (session: string) => void;
  readonly refreshingSession: string | null;
  readonly onIncompleteChange: (count: number) => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [enabled, setEnabled] = useState<ReadonlySet<string>>(new Set());
  const accounts = providerIds.length > 0 ? roster.filter(account => providerIds.includes(account.providerId)) : roster;
  const vendorAccounts = providerIds.length === 0 || providerIds.includes("xingchi") ? vendorRoster : [];
  const visibleSelectedCount = accounts.filter(account => selected.includes(account.id)).length;
  const scopedIds = new Set(accounts.map(account => account.id));
  const hiddenSelected = providerIds.length > 0 ? selected.filter(id => !scopedIds.has(id)) : [];
  const groups = new Map<string, ApiKeyAccountOption[]>();
  for (const vendor of vendorAccounts) groups.set(`session:${vendor.id}`, []);
  for (const account of accounts) {
    const group = account.providerId === "xingchi" && account.vendorSessionId ? `session:${account.vendorSessionId}` : `provider:${account.providerId}`;
    const rows = groups.get(group) ?? [];
    rows.push(account);
    groups.set(group, rows);
  }
  const incomplete = [...groups].filter(([id, rows]) => enabled.has(id) && !rows.some(row => selected.includes(row.id))).length;
  useEffect(() => { onIncompleteChange(incomplete); }, [incomplete, onIncompleteChange]);
  const normalized = query.trim().toLowerCase();
  return <div className="key-account-picker">
    <label className="form-label" htmlFor="key-account-search">Search accounts or keys</label>
    <input id="key-account-search" className="form-input" value={query} onChange={event => setQuery(event.target.value)} placeholder="Account, provider, key name or group…" />
    <p className="key-form-hint">{accounts.length} authorized keys · {visibleSelectedCount} selected. Unavailable keys remain visible within the selected providers.</p>
    {!loading && hiddenSelected.length > 0 ? <div className="key-warning" role="status">
      <p>{hiddenSelected.length} saved {hiddenSelected.length === 1 ? "selection is" : "selections are"} outside the current provider scope or unavailable. They are preserved until you remove them. Clear the provider selection to review all authorized accounts.</p>
      <Button size="sm" disabled={!restricted || busy} onClick={() => onSelect(selected.filter(id => !hiddenSelected.includes(id)))}>Remove hidden selections</Button>
    </div> : null}
    {accounts.length === 0 && vendorAccounts.length === 0 ? <p className="key-form-hint">No authorized accounts are configured yet.</p> : null}
    {[...groups].map(([groupId, rows]) => {
      const first = rows[0];
      const session = groupId.startsWith("session:") ? groupId.slice(8) : null;
      const vendor = vendorAccounts.find(account => account.id === session);
      const providerId = session ? "xingchi" : first!.providerId;
      const title = session ? vendor?.label ?? first?.vendorSessionLabel ?? `Vendor account ${session}` : providerId === "xingchi" ? "Unlinked Xingchi keys" : providerId;
      const selectedRows = rows.filter(row => selected.includes(row.id));
      const active = selectedRows.length > 0 || enabled.has(groupId);
      const expanded = !collapsed.has(groupId) || normalized.length > 0;
      const visible = rows.filter(row => selected.includes(row.id) || !normalized || `${title} ${row.providerId} ${row.label} ${row.vendorGroupName ?? ""} ${row.id}`.toLowerCase().includes(normalized));
      if (visible.length === 0 && (rows.length > 0 || (normalized && !title.toLowerCase().includes(normalized)))) return null;
      return <section key={groupId} className="key-vendor-card" data-selected={active || undefined}>
        <div className="key-vendor-head">
          <label className="key-account-choice">
            <input type="checkbox" aria-label={`Select account ${title}`} checked={active} disabled={!restricted || busy} onChange={event => {
              const checked = event.target.checked;
              setEnabled(current => { const next = new Set(current); if (checked) next.add(groupId); else next.delete(groupId); return next; });
              onSelect(checked ? [...selected] : selected.filter(id => !rows.some(row => row.id === id)));
              setCollapsed(current => { const next = new Set(current); next.delete(groupId); return next; });
            }} />
            <span><strong>{title}</strong><small>{providerId} · {selectedRows.length}/{rows.length} keys selected{vendor ? ` · ${vendor.status === "needs_login" ? "Sign-in required" : "Connected"}` : ""}</small></span>
          </label>
          <div className="key-account-actions">
            {session ? <>
              <Button size="sm" aria-pressed={primary === session} disabled={!restricted || busy || selectedRows.length === 0} onClick={() => onPrimary(primary === session ? null : session)}>
                {primary === session ? "★ Primary for this key" : "☆ Prefer this account"}
              </Button>
              <Button size="sm" disabled={busy || refreshingSession !== null} onClick={() => onRefresh(session)}>
                {refreshingSession === session ? "Refreshing…" : "Refresh metadata"}
              </Button>
            </> : null}
            <Button size="sm" variant="ghost" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`} onClick={() => setCollapsed(current => {
              const next = new Set(current); if (next.has(groupId)) next.delete(groupId); else next.add(groupId); return next;
            })}>{expanded ? "Hide keys" : "View keys"}</Button>
          </div>
        </div>
        {restricted && enabled.has(groupId) && selectedRows.length === 0 ? <p className="form-error key-account-empty" role="alert">Select at least one available API key for this account, or deselect the account.</p> : null}
        {rows.length === 0 ? <p className="key-form-hint key-account-empty">No saved API keys for this vendor account. Import a key or reconnect it from the provider page before selecting access.</p> : null}
        {expanded ? <div className="key-leaf-list">
          {visible.map(row => {
            const selectedKey = selected.includes(row.id);
            const error = errors[row.id];
            return <div key={row.id} className="key-leaf" data-invalid={Boolean(error) || undefined}>
              <label className="key-leaf-choice">
                <input type="checkbox" checked={selectedKey} disabled={!restricted || busy || (!row.selectable && !selectedKey)}
                  aria-label={`Select key ${row.label}`} aria-invalid={Boolean(error) || undefined} aria-describedby={error ? `key-error-${row.id}` : undefined}
                  onChange={event => onSelect(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
                <span><strong>{row.label}</strong><small>{row.vendorGroupName ?? (row.providerId === "xingchi" ? "Unknown vendor group" : "Provider credential")} · {row.status}{row.tenantId === null ? " · shared account" : ""}</small>
                  <small>{row.modelIds.length > 0 ? `${row.modelIds.length} known models` : "Model catalog not synced"}</small>
                  {!row.selectable ? <small className="key-warning">{DISABLED_REASONS[row.disabledReason ?? ""] ?? "Key is unavailable for a new selection"}</small> : null}
                </span>
              </label>
              {error ? <p className="form-error" id={`key-error-${row.id}`} role="alert">{error}</p> : null}
            </div>;
          })}
        </div> : null}
      </section>;
    })}
    {errors.selection ? <p className="form-error" role="alert">{errors.selection}</p> : null}
    {errors.primary ? <p className="form-error" role="alert">{errors.primary}</p> : null}
    {primary !== null && (providerIds.length === 0 || providerIds.includes("xingchi")) && !accounts.some(row => selected.includes(row.id) && row.vendorSessionId === primary) ? <p className="key-warning">Saved primary account is unavailable ({primary}). Choose a selected account or <button type="button" onClick={() => onPrimary(null)} disabled={busy}>clear primary</button>.</p> : null}
    <p className="key-form-hint">One key per authoritative vendor group in each Xingchi account. Other selected accounts remain fallback; accounts outside the selection are never used.</p>
  </div>;
}
