import { useEffect, useState, type ReactNode } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { ModelPickerModal, useAllModelsCatalog } from "./ModelPicker";
import { useNetworkPools } from "../lib/hooks/network";
import { networkPoolLabel } from "../lib/network-pool-label";
import { TENANT_KEY_SCOPES, type ApiKeyResponse, type NetworkPoolResponse, type TenantScope } from "../lib/contracts";
import { useApiKeyAccountOptions, useRefreshApiKeyAccountOptions } from "../lib/hooks/api-keys";
import { useProviders } from "../lib/hooks/providers";
import { providerDisplayName } from "../lib/provider-names";
import { ApiKeyAccountPicker } from "./ApiKeyAccountPicker";
import { accountSelectionErrors, retainSelectedAccountOptions } from "./api-key-account-policy";
import type { ApiErrorShape } from "../lib/api";
import type { FlatModelCatalogEntry } from "../lib/contracts";
import "./ApiKeyForm.css";

/**
 * What each assignable scope actually permits, as a tooltip on the checkbox.
 *
 * The catalog scopes are spelled out because their separation from
 * `dashboard:write` is the point: a key minted to read usage must not thereby
 * be able to add an upstream or delete a model.
 */
const SCOPE_DESCRIPTIONS: Record<TenantScope, string> = {
  "routing:invoke": "Call /v1/* gateway routes within this tenant.",
  "routing:cli_mapping": "Resolve persisted CLI source→target model mappings.",
  "dashboard:read": "Read this tenant's configuration and usage.",
  "dashboard:write": "Modify this tenant's configuration.",
  "providers:read": "Read provider rows, including accounts.",
  "providers:write": "Add, modify, or delete provider rows and their credentials.",
  "models:read": "Read catalog model rows.",
  "models:write": "Add, modify, or delete catalog model rows.",
};

type TokenBudgetMode = "recurring" | "one-time";
const TOKEN_SUFFIX: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
  t: 1_000_000_000_000,
};
/** Quick-pick token budgets offered next to every token limit input. */
const TOKEN_BUDGET_PRESETS = [
  { label: "1M", amount: 1_000_000, description: "1 million" },
  { label: "100M", amount: 100_000_000, description: "100 million" },
  { label: "1B", amount: 1_000_000_000, description: "1 billion" },
  { label: "1T", amount: 1_000_000_000_000, description: "1 trillion" },
] as const;
function parseTokenLimit(value: string): number | undefined {
  const raw = value.trim().toLowerCase();
  if (!raw) return undefined;
  const m = raw.match(/^([\d.]+)\s*([kmbt])?$/);
  if (!m) return undefined;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const mul = m[2] ? (TOKEN_SUFFIX[m[2]] ?? 1) : 1;
  return Math.round(num * mul);
}
function tokenInputValue(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const preset = TOKEN_BUDGET_PRESETS.find((entry) => entry.amount === value);
  if (preset) return preset.label;
  // Keep the stored integer exact: a notes-only edit must not round a quota.
  return String(value);
}
function parseLimit(value: string): number | undefined {
  const n = Number(value.trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}
function parseLimitOrNull(value: string): number | null | undefined {
  const n = parseLimit(value);
  // Empty input clears an existing limit; a parsed value is kept.
  return value.trim() === "" ? null : n;
}

/** Token limit input with 1M/100M/1B/1T quick-pick presets. */
function TokenBudgetField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const parsed = parseTokenLimit(value);
  const selected = TOKEN_BUDGET_PRESETS.find((preset) => preset.amount === parsed)?.label;
  return (
    <div>
      <Input
        label={label}
        id={`token-budget-${label.toLowerCase().replaceAll(" ", "-")}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. 1M, 500K"
        disabled={disabled}
      />
      <div
        style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" }}
        role="group"
        aria-label={`${label} presets`}
      >
        {TOKEN_BUDGET_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            aria-pressed={selected === preset.label}
            aria-label={`${preset.label}, ${preset.description} tokens`}
            onClick={() => onChange(preset.label)}
            disabled={disabled}
            style={{
              padding: "2px 8px",
              borderRadius: "6px",
              fontSize: "10px",
              fontWeight: 600,
              cursor: disabled ? "not-allowed" : "pointer",
              border: `1px solid ${selected === preset.label ? "var(--accent)" : "var(--inner-border)"}`,
              background: selected === preset.label ? "var(--accent-soft)" : "transparent",
              color: selected === preset.label ? "var(--accent)" : "var(--text-tertiary)",
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Picker value meaning "no binding": the key inherits provider routing. */
const DEFAULT_EGRESS = "default";

/** What each egress choice does, in the operator's terms. */
function egressHint(value: string, pools: readonly NetworkPoolResponse[]): string {
  if (value === DEFAULT_EGRESS) {
    return "Egress follows the provider account's own routing — the account's pool binding, its direct override, or the tenant pool group.";
  }
  const pool = pools.find((entry) => entry.id === value);
  const name = pool ? networkPoolLabel(pool) : "this pool";
  return `Every request from this key leaves through ${name}. A route whose account cannot use that pool is rejected rather than dialed direct.`;
}

export interface KeyFormInput {
  label: string;
  keyMode: ApiKeyResponse["keyMode"];
  keyPrefix?: string;
  key?: string;
  modelAllowlist: string[];
  providerAllowlist: string[];
  scopes: string[];
  providerAccountAllowlist?: string[] | null;
  primaryVendorSessionId?: string | null;
  /**
   * Egress binding. `null` clears it, `undefined` leaves it unchanged, and a
   * pool id narrows this key's traffic to that pool.
   */
  networkPoolId?: string | null;
  requestsPerMinute?: number | null;
  maxConcurrentRequests?: number | null;
  dailyTokenLimit?: number | null;
  monthlyTokenLimit?: number | null;
  lifetimeTokenBudget?: number | null;
  notesTitle?: string;
  notesSubtitle?: string;
  notesBody?: string;
}
interface KeyFormProps {
  mode: "create" | "edit";
  record: ApiKeyResponse | null;
  busy: boolean;
  onDone: (input: KeyFormInput) => void | Promise<void>;
  onClose: () => void;
  formId?: string;
  hideActions?: boolean;
  onValidityChange?: (valid: boolean) => void;
}
export function keyCredentialFields(
  keyMode: ApiKeyResponse["keyMode"],
  customKey: string,
  keyPrefix: string,
): Pick<KeyFormInput, "keyMode" | "key" | "keyPrefix"> {
  const key = keyMode === "personal" ? customKey.trim() : "";
  return {
    keyMode,
    keyPrefix: keyPrefix.trim() || undefined,
    ...(key ? { key } : {}),
  };
}
export function oneTimeSecretForMode(keyMode: ApiKeyResponse["keyMode"], secret: string | undefined): string | null {
  return keyMode === "personal" ? secret ?? null : null;
}
/** Read/display scope only: never changes the saved provider or model permissions. */
export function accountRosterScope(providers: readonly string[], models: readonly string[], catalog: readonly Pick<FlatModelCatalogEntry, "qualified" | "kind" | "providerId">[]): { providerIds: readonly string[]; blocked: boolean } {
  if (models.length === 0) return { providerIds: providers, blocked: false };
  const owners = new Set<string>();
  for (const model of models) {
    const matches = catalog.filter(entry => entry.qualified === model);
    const modelOwners = new Set(matches.filter(entry => entry.kind === "model").map(entry => entry.providerId));
    if (matches.length === 0 || matches.some(entry => entry.kind !== "model") || modelOwners.size !== 1) {
      return { providerIds: providers, blocked: providers.length === 0 };
    }
    owners.add([...modelOwners][0]!);
  }
  const providerIds = providers.length > 0 ? providers.filter(provider => owners.has(provider)) : [...owners];
  return { providerIds, blocked: providerIds.length === 0 };
}
export function ApiKeyForm({ mode, record, busy, onDone, onClose, formId = "api-key-form", hideActions = false, onValidityChange }: KeyFormProps): ReactNode {
  const [label, setLabel] = useState(record?.label ?? "");
  const [prefix, setPrefix] = useState(record?.keyPrefix ?? "");
  const [customKey, setCustomKey] = useState("");
  const [rpm, setRpm] = useState(record?.requestsPerMinute?.toString() ?? "");
  const [concurrent, setConcurrent] = useState(record?.maxConcurrentRequests?.toString() ?? "");
  const [daily, setDaily] = useState(tokenInputValue(record?.dailyTokenLimit));
  const [monthly, setMonthly] = useState(tokenInputValue(record?.monthlyTokenLimit));
  const [lifetime, setLifetime] = useState(tokenInputValue(record?.lifetimeTokenBudget));
  const [budgetMode, setBudgetMode] = useState<TokenBudgetMode>(record?.lifetimeTokenBudget != null ? "one-time" : "recurring");
  const [scopes, setScopes] = useState<string[]>(() => record ? [...record.scopes] : ["routing:invoke"]);
  const [models, setModels] = useState<string[]>(() => [...record?.modelAllowlist ?? []]);
  const [providers, setProviders] = useState<string[]>(() => [...record?.providerAllowlist ?? []]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [notesTitle, setNotesTitle] = useState(record?.notesTitle ?? "");
  const [notesSubtitle, setNotesSubtitle] = useState(record?.notesSubtitle ?? "");
  const [notesBody, setNotesBody] = useState(record?.notesBody ?? "");
  const [keyMode, setKeyMode] = useState<ApiKeyResponse["keyMode"]>(record?.keyMode ?? "personal");
  const [networkPoolId, setNetworkPoolId] = useState(record?.networkPoolId ?? DEFAULT_EGRESS);
  const [restricted, setRestricted] = useState(record?.providerAccountAllowlist != null);
  const [selected, setSelected] = useState<string[]>(() => [...record?.providerAccountAllowlist ?? []]);
  const [primary, setPrimary] = useState<string | null>(record?.primaryVendorSessionId ?? null);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [incompleteAccounts, setIncompleteAccounts] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [refreshingSession, setRefreshingSession] = useState<string | null>(null);
  const modelsCatalog = useAllModelsCatalog(keyMode === "share" && models.length > 0);
  const rosterScope = accountRosterScope(providers, models, modelsCatalog.items);
  const rosterBlocked = rosterScope.blocked || (models.length > 0 && modelsCatalog.isLoading);
  const accountQuery = useApiKeyAccountOptions(record?.id, keyMode === "share" && !rosterBlocked, rosterScope.providerIds);
  const providersQuery = useProviders();
  const refreshAccounts = useRefreshApiKeyAccountOptions();
  const poolsQuery = useNetworkPools();
  const accounts = retainSelectedAccountOptions(rosterBlocked ? [] : accountQuery.data?.accounts ?? [], selected);
  const vendorAccounts = rosterBlocked ? [] : accountQuery.data?.vendorAccounts ?? [];
  const providerOptions = new Map((providersQuery.data ?? []).map(provider => [provider.providerId, providerDisplayName(provider.providerId, provider.label)]));
  for (const providerId of [...providers, ...accounts.map(account => account.providerId)]) {
    if (providerId !== "unknown" && !providerOptions.has(providerId)) providerOptions.set(providerId, providerDisplayName(providerId));
  }
  const changeProviders = (next: string[]) => {
    setProviders(next);
    if (next.length === 0) return;
    const excluded = new Set(accounts.filter(account => account.providerId !== "unknown" && !next.includes(account.providerId)).map(account => account.id));
    if (selected.some(id => excluded.has(id))) {
      setSelected(current => current.filter(id => !excluded.has(id)));
      setPolicyDirty(true);
    }
    if (!next.includes("xingchi") && primary !== null) {
      setPrimary(null);
      setPolicyDirty(true);
    }
  };
  const primaryLabel = vendorAccounts.find(account => account.id === primary)?.label ?? accounts.find(account => account.vendorSessionId === primary && primary !== null)?.vendorSessionLabel ?? (primary ? `Unavailable account (${primary})` : "");
  const policyErrors = restricted ? accountSelectionErrors(accounts, selected, primary) : {};
  const budgetInvalid = (budgetMode === "one-time" ? [lifetime] : [daily, monthly]).some(value => value.trim() !== "" && parseTokenLimit(value) === undefined);
  const numberInvalid = [rpm, concurrent].some(value => value.trim() !== "" && parseLimit(value) === undefined);
  const mustValidatePolicy = mode === "create" || policyDirty;
  const policyInvalid = keyMode === "share" && restricted && mustValidatePolicy && (selected.length === 0 || incompleteAccounts > 0 || accountQuery.isPending || accountQuery.isError || Object.keys(policyErrors).length > 0);
  const valid = !busy && !(mode === "create" && !label.trim()) && !budgetInvalid && !numberInvalid && !policyInvalid && !(keyMode === "share" && rosterBlocked) && refreshingSession === null;
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const activePools = (poolsQuery.data ?? []).filter(pool => pool.status === "active");
  const selectedPool = poolsQuery.data?.find(pool => pool.id === networkPoolId);
  const poolOptions = [
    { value: DEFAULT_EGRESS, label: "Default (provider routing)" },
    ...activePools.map(pool => ({ value: pool.id, label: networkPoolLabel(pool) })),
    ...(networkPoolId !== DEFAULT_EGRESS && !activePools.some(pool => pool.id === networkPoolId)
      ? [{ value: networkPoolId, label: selectedPool ? `${networkPoolLabel(selectedPool)} (${selectedPool.status})` : `Saved pool ${networkPoolId} (unavailable)` }] : []),
  ];
  const refresh = async (session: string) => {
    setRefreshingSession(session);
    setRefreshNotice(null);
    try {
      const result = await refreshAccounts.mutateAsync(session);
      const reread = await accountQuery.refetch();
      if (reread.isError) throw reread.error;
      setRefreshNotice(`${result.updated} keys updated; ${result.unmatched} unmatched, ${result.unavailable} unavailable.${result.routingRefreshWarning ? " Routing refresh could not be confirmed." : ""} Your selections and other fields were kept.`);
    } catch {
      setRefreshNotice("Metadata refresh failed. Your selections and other fields were kept. Reconnect the vendor account if needed, then try again.");
    } finally { setRefreshingSession(null); }
  };
  const submit = async () => {
    if (!valid) return;
    setSubmitError(null);
    try {
      await onDone({
        label: label.trim(), ...keyCredentialFields(keyMode, customKey, prefix), scopes,
        modelAllowlist: models, providerAllowlist: providers,
        ...(keyMode === "share" && (mode === "create" || policyDirty) ? { providerAccountAllowlist: restricted ? selected : null, primaryVendorSessionId: restricted ? primary : null } : {}),
        networkPoolId: networkPoolId === DEFAULT_EGRESS ? (mode === "create" ? undefined : null) : networkPoolId,
        requestsPerMinute: parseLimitOrNull(rpm), maxConcurrentRequests: parseLimitOrNull(concurrent),
        dailyTokenLimit: budgetMode === "one-time" ? null : parseTokenLimit(daily) ?? null,
        monthlyTokenLimit: budgetMode === "one-time" ? null : parseTokenLimit(monthly) ?? null,
        lifetimeTokenBudget: budgetMode === "one-time" ? parseTokenLimit(lifetime) ?? null : null,
        notesTitle: notesTitle.trim(), notesSubtitle: notesSubtitle.trim(), notesBody: notesBody.trim(),
      });
    } catch (error) {
      const api = error as ApiErrorShape;
      const messages: Readonly<Record<string, string>> = {
        duplicate_vendor_group: "Select only one key per vendor group within each account. Review the selected keys below.",
        invalid_account_selection: "A selected key is unavailable or its metadata changed. Review the account list and refresh metadata.",
        invalid_primary_account: "The primary vendor account must contain a selected key. Choose another account or clear primary.",
      };
      setSubmitError(messages[api.code ?? ""] ?? api.message ?? "Could not save this API key. Your changes were kept.");
    }
  };
  return <form id={formId} className="key-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <aside className="key-policy-summary" aria-label="Policy summary">
      <strong>{keyMode === "share" ? "Share template" : "Personal credential"}</strong>
      <span>{models.length ? `${models.length} allowed models` : "All models"}{keyMode === "share" ? ` · ${restricted ? `${selected.length} selected keys` : "All authorized accounts"} · ${restricted && primary ? `Primary: ${primaryLabel}` : "No per-key primary"}` : " · Existing routing policy retained"}</span>
      {mode === "edit" && (record?.keyMode === "share" || keyMode === "share") ? <p>Policy edits apply to future children only. Existing children keep their original policy.</p> : null}
    </aside>
    {submitError ? <p className="form-error key-form-alert" role="alert">{submitError}</p> : null}
    <section className="key-form-section">
      <header><span className="key-section-number">01</span><div><h3>Identity and credential mode</h3><p>A recognizable name and the right kind of access.</p></div></header>
      <div className="key-mode-options" role="group" aria-label="Credential mode">
        {(["personal", "share"] as const).map(value => <button type="button" key={value} aria-pressed={keyMode === value} disabled={busy} onClick={() => setKeyMode(value)}>
          <strong>{value === "personal" ? "Personal" : "Share template"}</strong><span>{value === "personal" ? "A credential for your clients" : "Recipients generate their own keys"}</span>
        </button>)}
      </div>
      <p className="key-form-hint">{keyMode === "share" ? "A share template does not authenticate requests. Recipients generate their own child key from its public enrollment page." : record?.keyMode === "share" ? "Converting this template to a personal key revokes all child keys and enrollment links. A new personal secret will be shown once." : "A personal key authenticates requests directly; its secret is shown once when created or rotated."}</p>
      {record?.keyMode === "personal" && keyMode === "share" ? <p className="key-warning">Converting to a share template invalidates the current personal secret.</p> : null}
      <div className="key-form-grid">
        <Input id={`${formId}-name`} label="Name" value={label} onChange={event => setLabel(event.target.value)} placeholder="Team access" disabled={busy} autoFocus />
        {mode === "create" ? <Input id={`${formId}-prefix`} label="Key prefix" value={prefix} onChange={event => setPrefix(event.target.value)} placeholder="rk_ (default)…" disabled={busy || customKey.trim().length > 0} /> : null}
      </div>
      {mode === "create" && keyMode === "personal" ? <Input id={`${formId}-secret`} label="Custom API key value (optional)" value={customKey} onChange={event => setCustomKey(event.target.value)} placeholder="Leave blank to generate…" disabled={busy} /> : null}
    </section>
    <section className="key-form-section">
      <header><span className="key-section-number">02</span><div><h3>Model and account access</h3><p>Model permissions and the exact credentials allowed to serve them.</p></div></header>
      <div className="key-model-selection"><strong>Allowed models</strong><p className="key-form-hint">An empty model allowlist permits all models. Provider and account rules still apply.</p>
        <div className="key-model-chips">{models.length === 0 ? <span>All models allowed</span> : models.map(model => <span key={model}><code>{model}</code><button type="button" aria-label={`Remove model ${model}`} disabled={busy} onClick={() => setModels(current => current.filter(value => value !== model))}>×</button></span>)}</div>
        <Button size="sm" onClick={() => setPickerOpen(true)} disabled={busy}>Browse models</Button>
        <ModelPickerModal open={pickerOpen} onClose={() => setPickerOpen(false)} selected={models} onToggle={value => setModels(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value])} title="Select allowed models" multi />
      </div>
      <div className="key-provider-selection">
        <Select id={`${formId}-providers`} label="Provider allowlist" aria-label="Provider allowlist" value="" placeholder="Add provider…" disabled={busy}
          options={[...providerOptions].filter(([id]) => !providers.includes(id)).sort((left, right) => left[1].localeCompare(right[1])).map(([value, label]) => ({ value, label }))}
          onValueChange={value => { if (value && !providers.includes(value)) changeProviders([...providers, value]); }} />
        <div className="key-model-chips" aria-label="Selected providers">{providers.length === 0 ? <span>All providers allowed</span> : providers.map(provider => <span key={provider}><code>{providerOptions.get(provider) ?? providerDisplayName(provider)}</code><button type="button" aria-label={`Remove provider ${provider}`} disabled={busy} onClick={() => changeProviders(providers.filter(value => value !== provider))}>×</button></span>)}</div>
        <p className="key-form-hint">Add one or more providers. An empty selection permits all providers. Account choices follow this selection; changing providers removes selected keys outside the new scope.</p>
        {providersQuery.isError ? <p role="alert" className="key-form-hint">Could not load the provider catalog. Saved providers are retained. <button type="button" disabled={providersQuery.isFetching} onClick={() => void providersQuery.refetch()}>Retry provider list</button></p> : null}
      </div>
      {keyMode === "share" ? <>
      <fieldset className="key-account-mode"><legend>Account policy</legend>
        <label><input type="radio" name={`${formId}-account-mode`} checked={!restricted} disabled={busy} onChange={() => { setRestricted(false); setPolicyDirty(true); }} /> All authorized accounts <small>Unrestricted provider routing</small></label>
        <label><input type="radio" name={`${formId}-account-mode`} checked={restricted} disabled={busy} onChange={() => { setRestricted(true); setPolicyDirty(true); }} /> Only selected accounts and keys <small>No fallback outside your selection</small></label>
      </fieldset>
      {rosterBlocked ? <div role="alert" className="key-form-alert"><p>{modelsCatalog.isLoading ? "Resolving selected models before loading accounts…" : "Accounts are not loaded: the selected models have no matching provider scope, or their provider identity is unknown or ambiguous. Choose a matching explicit provider or clear the model selection."}</p>{modelsCatalog.isError ? <Button size="sm" onClick={modelsCatalog.refetch}>Retry model catalog</Button> : null}</div> : models.length > 0 ? <p className="key-form-hint">Account choices follow the selected models and providers. This display filter does not change your saved permissions.</p> : null}
      {!rosterBlocked && accountQuery.isPending && !accountQuery.data ? <p role="status" className="key-form-hint">Loading authorized accounts…</p> : null}
      {!rosterBlocked && accountQuery.isError ? <div role="alert" className="key-form-alert"><p>Could not load authorized accounts. Saved selections have not been removed.</p><Button size="sm" onClick={() => void accountQuery.refetch()} disabled={accountQuery.isFetching}>Retry account list</Button></div> : null}
      {refreshNotice ? <p role="status" className="key-form-hint">{refreshNotice}</p> : null}
      {!rosterBlocked ? <ApiKeyAccountPicker accounts={accounts} vendorAccounts={vendorAccounts} providerIds={rosterScope.providerIds} loading={accountQuery.isPending} selected={selected} primary={primary} restricted={restricted} busy={busy || refreshingSession !== null}
        errors={restricted ? policyErrors : {}} refreshingSession={refreshingSession} onRefresh={session => void refresh(session)}
        onIncompleteChange={setIncompleteAccounts}
        onSelect={ids => { setSelected(ids); setPolicyDirty(true); }} onPrimary={session => { setPrimary(session); setPolicyDirty(true); }} /> : null}
      {mode === "edit" && !policyDirty && Object.keys(policyErrors).length > 0 ? <p className="key-form-hint">The saved policy is retained for unrelated edits. Changing account access requires resolving the highlighted selections.</p> : null}
      </> : null}
    </section>
    <section className="key-form-section">
      <header><span className="key-section-number">03</span><div><h3>Limits and Proxy</h3><p>Control usage and keep egress predictable.</p></div></header>
      <div className="key-form-grid"><Input id={`${formId}-rpm`} label="Requests per minute" type="number" min="1" value={rpm} onChange={event => setRpm(event.target.value)} placeholder="Unlimited…" disabled={busy} />
        <Input id={`${formId}-concurrent`} label="Max concurrent requests" type="number" min="1" value={concurrent} onChange={event => setConcurrent(event.target.value)} placeholder="Unlimited…" disabled={busy} /></div>
      <div className="key-budget-head"><div><strong>Token budget</strong><p className="key-form-hint">{budgetMode === "one-time" ? "One-time cap; it does not reset." : "Daily and monthly limits reset automatically."}</p></div>
        <div className="key-budget-mode" role="group" aria-label="Token budget mode">{(["recurring", "one-time"] as const).map(value => <button type="button" key={value} disabled={busy} aria-pressed={budgetMode === value} onClick={() => setBudgetMode(value)}>{value === "recurring" ? "Recurring" : "One-time"}</button>)}</div>
      </div>
      {budgetMode === "one-time" ? <TokenBudgetField label="One-time token limit" value={lifetime} onChange={setLifetime} disabled={busy} /> : <div className="key-form-grid"><TokenBudgetField label="Daily token limit" value={daily} onChange={setDaily} disabled={busy} /><TokenBudgetField label="Monthly token limit" value={monthly} onChange={setMonthly} disabled={busy} /></div>}
      {budgetInvalid || numberInvalid ? <p role="alert" className="form-error">Use a positive limit, or leave it empty for unlimited. Token limits accept K, M, B and T.</p> : null}
      <Select id={`${formId}-egress`} label="Egress pool" aria-label="Proxy pool for this key" value={networkPoolId} onValueChange={setNetworkPoolId} disabled={busy || poolsQuery.isPending} options={poolOptions} />
      {!poolsQuery.isPending && activePools.length === 0 && networkPoolId === DEFAULT_EGRESS ? <p className="key-form-hint">No active proxy pool exists in this tenant. Default (provider routing) remains in use.</p> : null}
      <p className="key-form-hint">{keyMode === "share" ? "Forces this template and every child key minted from it through one network pool. " : ""}{egressHint(networkPoolId, poolsQuery.data ?? [])}</p>
    </section>
    <details className="key-form-section key-advanced"><summary><span className="key-section-number">04</span><span>Advanced · scopes and share notes</span></summary>
      <fieldset className="key-scopes"><legend>Assignable scopes</legend>{TENANT_KEY_SCOPES.map(scope => <label key={scope} title={SCOPE_DESCRIPTIONS[scope]}><input type="checkbox" checked={scopes.includes(scope)} disabled={busy} onChange={() => setScopes(current => current.includes(scope) ? current.filter(value => value !== scope) : [...current, scope])} /><span>{scope}<small>{SCOPE_DESCRIPTIONS[scope]}</small></span></label>)}</fieldset>
      <div className="key-form-grid"><Input id={`${formId}-notes-title`} label="Title" value={notesTitle} onChange={event => setNotesTitle(event.target.value)} disabled={busy} /><Input id={`${formId}-notes-subtitle`} label="Subtitle" value={notesSubtitle} onChange={event => setNotesSubtitle(event.target.value)} disabled={busy} /></div>
      <Input id={`${formId}-notes-body`} label="Body" value={notesBody} onChange={event => setNotesBody(event.target.value)} disabled={busy} />
      <p className="key-form-hint">Share notes are optional copy shown on the public share page. Existing model prefix and denylist rules remain unchanged.</p>
    </details>
    {!hideActions ? <div className="key-form-actions"><Button size="sm" onClick={onClose} disabled={busy}>Cancel</Button><Button size="sm" type="submit" disabled={!valid}>{busy ? "Saving…" : mode === "create" ? "Create API key" : "Save changes"}</Button></div> : null}
  </form>;
}
