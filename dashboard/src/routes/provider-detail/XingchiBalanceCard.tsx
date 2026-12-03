/**
 * Xingchi balance and daily check-in card.
 *
 * The numbers come from one cached snapshot (`GET /quota/xingchi-balance`)
 * rather than a per-account read: xingchi accounts are registered in the
 * gateway's own store, and the quota collector writes their balances together,
 * so a single snapshot keeps the total and the rows from disagreeing.
 *
 * Before the collector's first write the route answers `available: false` with
 * no rows. The card renders that state as an empty snapshot, not a zero
 * balance — a zero would read as "spent", which is a different fact.
 */
import { BarChart3, CalendarCheck, Check, ChevronRight, Gift, Link2, Loader2, Power, RefreshCw, Star, Wallet } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ProviderIcon } from "../../components/ProviderIcon";
import { Card, CardBody, CardHeader } from "../../components/ui/card";
import { Inline } from "../../components/ui/inline";
import { Dialog } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { EmptyState } from "../../components/ui/state";
import { getErrorMessage } from "../../lib/helpers";
import {
  useSetXingchiAutoClaim,
  useTriggerXingchiCheckin,
  useXingchiAutoClaim,
  useRefreshXingchiBalance,
  useXingchiBalance,
  useRedeemXingchiCode,
  type XingchiAccountBalance,
  type XingchiAuthState,
  type XingchiCheckinOutcome,
  type XingchiCheckinState,
  type XingchiUnboundSession,
  type XingchiRedeemResponse,
} from "../../lib/hooks/quota";
import type { ProviderAccountResponse } from "../../lib/contracts";
import { useUpdateProviderAccount } from "../../lib/hooks/providers";
import { toast } from "../../lib/toast";
import { XingchiStatsDialog } from "./XingchiStatsDialog";
import { XingchiLinkSessionDialog } from "./XingchiLinkSessionDialog";

/** Resolve routing keys only from IDs supplied by the tenant-scoped APIs. */
export function xingchiPrimaryAccounts(
  rows: readonly XingchiAccountBalance[],
  accounts: readonly ProviderAccountResponse[],
): readonly ProviderAccountResponse[] {
  const sessionIds = new Set(rows.flatMap((row) => row.vendorSessionId ? [row.vendorSessionId] : []));
  const accountIds = new Set(rows.flatMap((row) => row.providerAccountId ? [row.providerAccountId] : []));
  return accounts.filter((account) =>
    account.providerId.trim().toLowerCase() === "xingchi" && account.tenantId != null &&
    (accountIds.has(account.id) || (account.vendorSessionId != null && sessionIds.has(account.vendorSessionId))),
  );
}

export interface XingchiPrimarySaveResult {
  readonly account: ProviderAccountResponse;
  readonly isPrimary: boolean;
  readonly error: string | null;
}

/** Every request addresses one verified key; failures never undo successful siblings. */
export async function updateXingchiPrimaryGroup(
  accounts: readonly ProviderAccountResponse[],
  isPrimary: boolean,
  update: (account: ProviderAccountResponse, isPrimary: boolean) => Promise<ProviderAccountResponse>,
): Promise<readonly XingchiPrimarySaveResult[]> {
  return Promise.all(accounts.map(async (account) => {
    try {
      const saved = (account.isPrimary === true) === isPrimary ? account : await update(account, isPrimary);
      if ((saved.isPrimary === true) !== isPrimary) throw new Error("Primary status was not saved");
      return { account, isPrimary, error: null };
    } catch (error) {
      return { account, isPrimary: account.isPrimary === true, error: getErrorMessage(error, "Unable to update primary status") };
    }
  }));
}

function XingchiPrimaryAction({ accounts, name }: {
  readonly accounts: readonly ProviderAccountResponse[];
  readonly name: string;
}): ReactNode {
  const update = useUpdateProviderAccount();
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState<{
    target: boolean;
    results: readonly XingchiPrimarySaveResult[];
    error: string | null;
  } | null>(null);
  const current = accounts.map((account) => {
    const result = attempt?.results.find((entry) => entry.account === account);
    return result ? { ...account, isPrimary: result.isPrimary } : account;
  });
  const count = current.filter((account) => account.isPrimary === true).length;
  const isPrimary = count === current.length;
  const partial = count > 0 && !isPrimary;
  const run = async () => {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    const target = attempt?.error ? attempt.target : !isPrimary;
    const results = await updateXingchiPrimaryGroup(current, target, (account, value) =>
      update.mutateAsync({ providerId: account.providerId, accountId: account.id, request: { isPrimary: value } }),
    );
    const failures = results.filter((result) => result.error !== null);
    const error = failures.length > 0
      ? `${failures.length}/${accounts.length} kunci gagal diperbarui: ${failures[0]!.error}. Klik untuk mencoba lagi.`
      : null;
    setAttempt({ target, results: results.map((result, index) => ({ ...result, account: accounts[index]! })), error });
    setPending(false);
    saving.current = false;
    if (error) toast.error("Primary update failed", error);
  };

  if (accounts.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "3px" }}>
      <Button
        size="sm"
        variant="secondary"
        icon={pending ? <Loader2 size={12} className="animate-spin" /> : isPrimary ? undefined : <Star size={12} />}
        style={isPrimary ? { color: "var(--green)", background: "var(--green-soft)", borderColor: "transparent", height: "24px", padding: "0 8px" } : undefined}
        aria-label={`${attempt?.error ? "Coba lagi" : isPrimary ? "Hapus utama" : "Jadikan utama"}: ${name} (${accounts.length} kunci)`}
        aria-pressed={partial ? "mixed" : isPrimary}
        aria-busy={pending}
        disabled={pending}
        onClick={() => void run()}
        title={isPrimary ? "Hapus preferensi utama; semua kunci vendor ini tetap tersedia sebagai fallback" : "Utamakan semua kunci vendor ini; akun lain tetap tersedia sebagai fallback"}
      >
        {pending ? "Menyimpan…" : attempt?.error ? "Coba lagi" : isPrimary ? <><span>Utama</span><Check size={12} aria-hidden="true" /></> : "Jadikan utama"}
      </Button>
      {partial ? <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{count}/{accounts.length} utama</span> : null}
      {attempt?.error ? <span role="alert" style={{ maxWidth: "240px", fontSize: "11px", color: "var(--red)" }}>{attempt.error}</span> : null}
    </div>
  );
}

export function supportsXingchiBalance(providerId: string): boolean {
  return providerId.trim().toLowerCase() === "xingchi";
}

function formatMoney(value: number | null): string {
  if (value === null) return "—";
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function formatClock(iso: string | null): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function checkinState(
  checkin: XingchiCheckinState | null,
  authState: XingchiAuthState | undefined,
): {
  readonly text: string;
  readonly tone: "ok" | "info" | "disabled";
} {
  // A dead session is a specific diagnosis, not an unexplained blank: the
  // operator's next move is to re-import the account, so say that instead of
  // "state unavailable", which reads like the vendor is down.
  if (authState === "needs_login")
    return { text: "session expired — re-import", tone: "disabled" };
  if (checkin === null) return { text: "check-in state unavailable", tone: "disabled" };
  if (!checkin.enabled) return { text: "disabled", tone: "disabled" };
  if (checkin.claimedToday) return { text: "claimed today", tone: "ok" };
  return { text: `available, next at ${formatClock(checkin.nextClaimAt)}`, tone: "info" };
}

/** The form displays only named receipt fields, never the upstream message. */
export function XingchiRedeemForm({ targetLabel, code, pending, result, error, onCodeChange, onRedeem, onClose }: {
  readonly targetLabel: string;
  readonly code: string;
  readonly pending: boolean;
  readonly result: XingchiRedeemResponse | null;
  readonly error: string | null;
  readonly onCodeChange: (code: string) => void;
  readonly onRedeem: (code: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const ready = !pending && code.trim().length > 0;
  const kind = result?.type === "balance" || result?.type === "admin_balance" ? "Balance credit"
    : result?.type === "concurrency" || result?.type === "admin_concurrency" ? "Concurrency credit" : "Subscription";
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (ready) onRedeem(code.trim());
    }} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <p style={{ margin: 0, fontSize: "13px", color: "var(--text-secondary)" }}>
        Redeem for <strong style={{ color: "var(--text-primary)" }}>{targetLabel}</strong>. This changes this vendor account only.
      </p>
      <Input id="xingchi-redeem-code" label="Redeem code" value={code} onChange={(event) => onCodeChange(event.target.value)}
        autoComplete="off" spellCheck={false} autoCapitalize="none" disabled={pending} />
      {error ? <p role="alert" style={{ margin: 0, fontSize: "12px", color: "var(--red)" }}>{error}</p> : null}
      {result ? (
        <div role="status" style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "var(--text-primary)" }}>
          <strong>Code redeemed.</strong>
          <span>{kind}: {result.value.toLocaleString("en-US")}</span>
          {result.new_balance !== undefined ? <span>New balance: {result.new_balance.toLocaleString("en-US")}</span> : null}
          {result.new_concurrency !== undefined ? <span>New concurrency: {result.new_concurrency.toLocaleString("en-US")}</span> : null}
          {result.group_name !== undefined ? <span>Group: {result.group_name}</span> : null}
          {result.validity_days !== undefined ? <span>Validity: {result.validity_days} days</span> : null}
        </div>
      ) : null}
      <Inline gap="8px" style={{ justifyContent: "flex-end" }}>
        <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>Close</Button>
        <Button type="submit" disabled={!ready} icon={pending ? <Loader2 size={13} className="animate-spin" /> : <Gift size={13} />}>
          {pending ? "Redeeming…" : "Redeem code"}
        </Button>
      </Inline>
    </form>
  );
}

function XingchiRedeemDialog({ vendorSessionId, email, label, onClose }: {
  readonly vendorSessionId: string;
  readonly email: string | null;
  readonly label: string;
  readonly onClose: () => void;
}): ReactNode {
  const mutation = useRedeemXingchiCode(vendorSessionId, email);
  const [code, setCode] = useState("");
  const [result, setResult] = useState<XingchiRedeemResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const close = () => {
    if (submitting.current) return;
    setCode("");
    setResult(null);
    setError(null);
    onClose();
  };
  const redeem = async (value: string) => {
    if (submitting.current || !value.trim()) return;
    submitting.current = true;
    setError(null);
    setResult(null);
    try {
      const receipt = await mutation.redeem(value);
      setCode("");
      setResult(receipt);
    } catch {
      setError("Code could not be redeemed. Check the account and code; if the outcome is uncertain, verify the vendor account before trying again.");
    } finally {
      submitting.current = false;
    }
  };
  return (
    <Dialog open onClose={close} title="Redeem code" description={`Redeem a code for ${label}`} width={480}>
      <XingchiRedeemForm targetLabel={label} code={code} pending={mutation.isPending} result={result} error={error}
        onCodeChange={(value) => { setCode(value); setResult(null); setError(null); }} onRedeem={(value) => void redeem(value)} onClose={close} />
    </Dialog>
  );
}

/** One account row: email, balance, check-in state, its own check-in button. */
function XingchiAccountRow({ account, primaryAccounts, busy, onCheckin, onStats, onDedicated, onRedeem, onLink }: {
  readonly account: XingchiAccountBalance;
  readonly primaryAccounts: readonly ProviderAccountResponse[];
  readonly busy: boolean;
  readonly onCheckin: (email: string) => void;
  readonly onStats: (account: XingchiAccountBalance) => void;
  readonly onDedicated: (account: XingchiAccountBalance) => void;
  readonly onRedeem: (account: XingchiAccountBalance) => void;
  readonly onLink: (account: XingchiAccountBalance) => void;
}): ReactNode {
  const state = checkinState(account.checkin, account.authState);
  const settled = account.checkin !== null && (!account.checkin.enabled || account.checkin.claimedToday);
  const sessionLinked = account.auth === "session" && account.email !== null;
  const name = account.email ?? account.label ?? "xingchi account";

  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "8px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
        <span style={{ fontSize: "13px", fontWeight: 500, color: "var(--text-primary)" }}>{name}</span>
        <Inline gap="6px">
          {account.auth === "api_key_only" ? <Badge tone="warn">session not linked</Badge> : null}
          {account.auth === "unlinked" ? <Badge tone="disabled">unlinked</Badge> : null}
          {sessionLinked ? <Badge tone={state.tone}>{state.text}</Badge> : null}
          {account.error !== null ? <span style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>{account.error}</span> : null}
        </Inline>
      </div>
      <Inline gap="12px">
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "1px" }}>
          <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>{formatMoney(account.balance)}</span>
          <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>recharged {formatMoney(account.totalRecharged)}</span>
        </div>
        <Button variant="secondary" size="sm" icon={<Wallet size={13} />}
          disabled={!sessionLinked || account.authState === "needs_login"} onClick={() => onDedicated(account)}
          aria-label={`Dedicated quota for ${name}`}
          title={!sessionLinked ? "Dedicated quota needs a linked vendor dashboard session" : account.authState === "needs_login" ? "Reconnect the vendor dashboard session to read dedicated quota" : `Read vendor-reported dedicated quota for ${name}; separate from the main balance`}>
          Dedicated quota
        </Button>
        {account.vendorSessionId ? (
          <Button variant="secondary" size="sm" icon={<Gift size={13} />}
            disabled={!sessionLinked || account.authState === "needs_login"} aria-label={`Redeem code for ${name}`}
            onClick={() => onRedeem(account)} title={`Redeem a code for ${name}; applies only to this vendor account`}>Redeem</Button>
        ) : null}
        <XingchiPrimaryAction accounts={primaryAccounts} name={name} />
        {account.providerAccountId !== null && account.auth !== "session" ? (
          <Button variant="secondary" size="sm" icon={<Link2 size={13} />} onClick={() => onLink(account)} title={`Link the vendor dashboard session for ${name} to read quota and check-in`}>Link session</Button>
        ) : null}
        <Button variant="secondary" size="sm" icon={<BarChart3 size={13} />} onClick={() => onStats(account)} title={`Vendor quota, rebates and lucky-wheel state for ${name}`}>Stats</Button>
        <Button variant="secondary" size="sm" icon={busy ? <Loader2 size={13} className="animate-spin" /> : settled ? <Check size={13} /> : <CalendarCheck size={13} />}
          disabled={busy || settled || !sessionLinked}
          onClick={() => { if (account.email !== null) onCheckin(account.email); }}
          title={!sessionLinked ? "Check-in needs the vendor dashboard session for this email; an API key cannot claim it." : settled ? "Nothing to claim for this account right now." : `Run today's xingchi check-in for ${name}`}>
          {busy ? "Checking in…" : settled ? "Checked in" : "Check in"}
        </Button>
      </Inline>
    </div>
  );
}

/**
 * Vendor login a row belongs to.
 *
 * Two keys bought under one vendor account share `account_email` once their
 * sessions are linked, and the operator thinks in logins: one balance, one
 * check-in. A row with no email falls back to a label shaped like an address
 * (the link dialog accepts one), and otherwise stays its own group so
 * unrelated keys are never merged on a guess.
 */
function vendorKeyOf(account: XingchiAccountBalance): string | null {
  if (account.vendorSessionId) return `session:${account.vendorSessionId}`;
  const email = account.email?.trim().toLowerCase();
  if (email) return `email:${email}`;
  const label = account.label?.trim().toLowerCase() ?? "";
  if (label.includes("@")) return `email:${label}`;
  return account.providerAccountId === null ? null : `account:${account.providerAccountId}`;
}

/** Buckets rows by vendor login, preserving catalog order. */
function groupByVendor(
  accounts: readonly XingchiAccountBalance[],
): ReadonlyArray<readonly XingchiAccountBalance[]> {
  const groups: XingchiAccountBalance[][] = [];
  const index = new Map<string, number>();
  for (const account of accounts) {
    const key = vendorKeyOf(account);
    if (key !== null && index.has(key)) {
      groups[index.get(key)!]!.push(account);
      continue;
    }
    if (key !== null) index.set(key, groups.length);
    groups.push([account]);
  }
  return groups;
}

/** Total keys under one vendor login, phrased as the disclosure label. */
export function sharedVendorKeysLabel(total: number): string {
  return total === 1 ? "1 key shares this vendor account" : `${total} keys share this vendor account`;
}

/**
 * Sibling keys under one vendor login, behind a collapsed disclosure.
 *
 * The header already owns the balance and the actions; the shared-key lines are
 * reference data, so they stay folded until asked for. Each vendor group mounts
 * its own instance, which is why the open state is local.
 */
export function XingchiSharedKeysDisclosure({ keys, onLink, open, onToggle, listId }: {
  readonly keys: readonly XingchiAccountBalance[];
  readonly onLink: (account: XingchiAccountBalance) => void;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly listId: string;
}): ReactNode {
  if (keys.length === 0) return null;
  const sharedKeyCount = keys.length + 1;
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          alignSelf: "flex-start",
          background: "none",
          border: 0,
          padding: "1px 0",
          marginLeft: "12px",
          cursor: "pointer",
          color: "var(--text-tertiary)",
          fontSize: "11px",
          lineHeight: "16px",
          textAlign: "left",
        }}
      >
        <ChevronRight
          size={12}
          style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 120ms" }}
        />
        {sharedVendorKeysLabel(sharedKeyCount)}
      </button>
      {open ? (
        <div
          id={listId}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "3px",
            paddingLeft: "12px",
            borderLeft: "1px solid var(--border)",
            marginLeft: "12px",
          }}
        >
          {keys.map((key) => (
            <Inline
              key={key.providerAccountId ?? key.label ?? "xingchi-key"}
              gap="6px"
              style={{ justifyContent: "space-between" }}
            >
              <span style={{ fontSize: "12px", color: "var(--text-secondary)", minWidth: 0 }}>
                {key.label}
              </span>
              <Inline gap="6px">
                {key.auth === "api_key_only" ? <Badge tone="warn">no session</Badge> : null}
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Link2 size={12} />}
                  onClick={() => onLink(key)}
                  title={`Link the vendor dashboard session for ${key.label}`}
                >
                  Link
                </Button>
              </Inline>
            </Inline>
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * One vendor login: the balance row plus every key registered under it.
 *
 * Two API keys on one login used to render as two accounts, which disagreed
 * with the Accounts card and made the shared balance look doubled. The header
 * keeps the single balance/check-in/stats/link controls; the nested lines name
 * each key so the operator can tell which one serves which group.
 */
function XingchiVendorGroup({
  accounts,
  providerAccounts,
  busyEmail,
  onCheckin,
  onStats,
  onDedicated,
  onRedeem,
  onLink,
}: {
  readonly accounts: readonly XingchiAccountBalance[];
  readonly providerAccounts: readonly ProviderAccountResponse[];
  readonly busyEmail: string | null | undefined;
  readonly onCheckin: (email: string) => void;
  readonly onStats: (account: XingchiAccountBalance) => void;
  readonly onDedicated: (account: XingchiAccountBalance) => void;
  readonly onRedeem: (account: XingchiAccountBalance) => void;
  readonly onLink: (account: XingchiAccountBalance) => void;
}): ReactNode {
  const primary = accounts[0]!;
  const primaryAccounts = xingchiPrimaryAccounts(accounts, providerAccounts);
  // A quota session may name only its representative key. Keep every verified
  // sibling visible under the same native vendor header and Link layout.
  const [keysOpen, setKeysOpen] = useState(false);
  const keysListId = useId();
  const represented = new Set(accounts.flatMap((account) => account.providerAccountId ? [account.providerAccountId] : []));
  const keys: readonly XingchiAccountBalance[] = [
    ...accounts.slice(1),
    ...primaryAccounts.filter((account) => !represented.has(account.id)).map((account) => ({
      ...primary, providerAccountId: account.id, vendorSessionId: account.vendorSessionId, label: account.label,
    })),
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
      <XingchiAccountRow
        account={primary}
        primaryAccounts={primaryAccounts}
        busy={busyEmail === primary.email}
        onCheckin={onCheckin}
        onStats={onStats}
        onDedicated={onDedicated}
        onRedeem={onRedeem}
        onLink={onLink}
      />
      <XingchiSharedKeysDisclosure keys={keys} onLink={onLink} open={keysOpen} onToggle={() => setKeysOpen((current) => !current)} listId={keysListId} />
    </div>
  );
}

/**
 * Vendor sessions with no provider account claiming them.
 *
 * Collapsed by default and collapsed again on every load: the default view has
 * to be one row per account, so a session that is merely parked here must not
 * inflate the count the operator reads. The balance is real, which is why the
 * subsection exists at all instead of dropping the row.
 */
function UnboundSessions({ sessions }: { readonly sessions: readonly XingchiUnboundSession[] }): ReactNode {
  const [open, setOpen] = useState(false);
  if (sessions.length === 0) return null;
  const total = sessions.reduce((sum, session) => sum + (session.balance ?? 0), 0);
  return (
    <div
      style={{
        border: "1px dashed var(--border)",
        borderRadius: "8px",
        padding: "6px 10px",
        display: "flex",
        flexDirection: "column",
        gap: "6px",
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          background: "none",
          border: 0,
          padding: 0,
          cursor: "pointer",
          color: "var(--text-secondary)",
          fontSize: "12px",
          textAlign: "left",
        }}
      >
        <ChevronRight
          size={13}
          style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 120ms" }}
        />
        Vendor sessions without an API key ({sessions.length})
        <span style={{ color: "var(--text-tertiary)" }}>· {formatMoney(total)}</span>
      </button>
      {open ? (
        <div style={{ display: "grid", gap: "6px" }}>
          <p style={{ margin: 0, fontSize: "11px", color: "var(--text-tertiary)" }}>
            These dashboard sessions are live but not bound to an account row. Add an API key for
            one, or link it from that account&apos;s row, and it moves up.
          </p>
          {sessions.map((session) => (
            <div
              key={session.email}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                padding: "6px 8px",
                borderRadius: "6px",
                background: "var(--surface-muted)",
              }}
            >
              <span style={{ fontSize: "12.5px", color: "var(--text-primary)", minWidth: 0 }}>
                {session.email}
              </span>
              <Inline gap="10px">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                  {formatMoney(session.balance)}
                </span>
                <Badge tone="info">unbound</Badge>
              </Inline>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function summarize(results: readonly XingchiCheckinOutcome[]): string {
  let claimed = 0;
  let already = 0;
  let disabled = 0;
  let failed = 0;
  for (const result of results) {
    if (result.state === "claimed") claimed += 1;
    else if (result.state === "already") already += 1;
    else if (result.state === "disabled") disabled += 1;
    else failed += 1;
  }
  const parts: string[] = [];
  if (claimed > 0) parts.push(`${claimed} claimed`);
  if (already > 0) parts.push(`${already} already`);
  if (disabled > 0) parts.push(`${disabled} disabled`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.length > 0 ? parts.join(" · ") : "nothing to claim";
}

export function XingchiBalanceCard({
  providerId,
  providerAccounts = [],
}: {
  readonly providerId: string;
  readonly providerAccounts?: readonly ProviderAccountResponse[];
}): ReactNode {
  const balance = useXingchiBalance();
  const refreshBalance = useRefreshXingchiBalance();
  const checkin = useTriggerXingchiCheckin();
  const autoClaim = useXingchiAutoClaim();
  const setAutoClaim = useSetXingchiAutoClaim();
  const [summary, setSummary] = useState<string | null>(null);
  const [statsView, setStatsView] = useState<{
    readonly account: XingchiAccountBalance;
    readonly dedicatedOnly: boolean;
  } | null>(null);
  const [linkAccount, setLinkAccount] = useState<XingchiAccountBalance | null>(null);
  const [redeemAccount, setRedeemAccount] = useState<XingchiAccountBalance | null>(null);
  const autoEnabled = autoClaim.data?.enabled === true;

  if (!supportsXingchiBalance(providerId)) return null;

  const data = balance.data;
  const available = data?.available !== false;
  const accounts = data?.accounts ?? [];
  const unbound = data?.unboundSessions ?? [];

  const runCheckin = (email?: string) => {
    checkin.mutate(email === undefined ? {} : { email }, {
      onSuccess: (result) => {
        const text = email === undefined ? summarize(result.results) : result.results[0]?.message ?? summarize(result.results);
        setSummary(text);
        if (result.ok) toast.success("Xingchi check-in", text);
        else toast.error("Xingchi check-in failed", text);
      },
      onError: (error) => {
        setSummary(null);
        toast.error("Xingchi check-in failed", getErrorMessage(error));
      },
    });
  };

  const toggleAutoClaim = () => {
    setAutoClaim.mutate(!autoEnabled, {
      onSuccess: (result) => {
        toast.success("Xingchi auto daily", result.enabled ? "Enabled — claim pass started" : "Disabled");
        // Enabling fires a claim pass in the background; reread once it has had
        // time to land so the badge and the balances are not one pass behind.
        if (result.enabled) {
          window.setTimeout(() => {
            void autoClaim.refetch();
            void balance.refetch();
          }, 4_000);
        }
      },
      onError: (error) => toast.error("Xingchi auto daily failed", getErrorMessage(error)),
    });
  };

  return (
    <>
    <Card>
      <CardHeader
        title="Xingchi accounts"
        subtitle="Account balance and the vendor's daily check-in"
        icon={<ProviderIcon icon="xingchi" name="Xingchi" size={16} />}
        action={
          <Inline gap="8px">
            {summary !== null ? <Badge tone="info">{summary}</Badge> : null}
            <Button
              variant="secondary"
              size="sm"
              icon={
                setAutoClaim.isPending || autoClaim.isPending ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Power size={13} />
                )
              }
              disabled={setAutoClaim.isPending}
              onClick={toggleAutoClaim}
              title="Claim the daily credit automatically while the gateway is running"
            >
              <Inline gap="6px">
                Auto daily
                <Badge tone={autoEnabled ? "ok" : "disabled"}>{autoEnabled ? "on" : "off"}</Badge>
              </Inline>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={
                balance.isFetching || refreshBalance.isPending ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <RefreshCw size={13} />
                )
              }
              disabled={balance.isFetching || refreshBalance.isPending}
              onClick={() => refreshBalance.mutate()}
              title="Re-read every linked session from the vendor"
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={
                checkin.isPending && checkin.variables?.email === undefined ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <CalendarCheck size={13} />
                )
              }
              disabled={checkin.isPending || accounts.length === 0}
              onClick={() => runCheckin()}
              title="Run today's check-in for every xingchi account"
            >
              Check in all
            </Button>
          </Inline>
        }
      />
      <CardBody>
        {balance.isPending && data === undefined ? (
          <p style={{ margin: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
            Loading the balance snapshot…
          </p>
        ) : balance.isError ? (
          <p style={{ margin: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
            {getErrorMessage(balance.error, "Failed to load the xingchi balance snapshot")}
          </p>
        ) : !available ? (
          <EmptyState
            title="No xingchi accounts yet"
            message="Add an account with an API key, or import a vendor dashboard session, and it will appear here."
          />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <Inline gap="8px" style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>
                Total balance {formatMoney(data?.totalBalance ?? 0)}
              </span>
              <Badge tone="info">
                {data?.healthy ?? 0}/{data?.total ?? 0} healthy
              </Badge>
            </Inline>
            {accounts.length === 0 ? (
              <p style={{ margin: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
                No xingchi accounts registered yet.
              </p>
            ) : (
              <div style={{ display: "grid", gap: "8px" }}>
                {groupByVendor(accounts).map((group) => (
                  <XingchiVendorGroup
                    key={vendorKeyOf(group[0]!) ?? group[0]!.providerAccountId ?? "xingchi-row"}
                    accounts={group}
                    providerAccounts={providerAccounts}
                    busyEmail={checkin.isPending ? checkin.variables?.email : undefined}
                    onCheckin={runCheckin}
                    onStats={(account) => setStatsView({ account, dedicatedOnly: false })}
                    onDedicated={(account) => setStatsView({ account, dedicatedOnly: true })}
                    onRedeem={setRedeemAccount}
                    onLink={setLinkAccount}
                  />
                ))}
              </div>
            )}
            <UnboundSessions sessions={unbound} />
            <p style={{ margin: 0, fontSize: "11px", color: "var(--text-tertiary)" }}>
              Updated {formatRelative(data?.updatedAt)}
            </p>
          </div>
        )}
      </CardBody>
    </Card>
    <XingchiLinkSessionDialog
      open={linkAccount !== null}
      providerAccountId={linkAccount?.providerAccountId ?? null}
      defaultEmail={linkAccount?.email ?? null}
      onClose={() => setLinkAccount(null)}
      onLinked={() => void balance.refetch()}
    />
    <XingchiStatsDialog
      open={statsView !== null}
      email={statsView?.account.email ?? null}
      auth={statsView?.account.auth ?? "unlinked"}
      label={statsView?.account.email ?? statsView?.account.label ?? "xingchi account"}
      dedicatedOnly={statsView?.dedicatedOnly ?? false}
      onClose={() => setStatsView(null)}
    />
    {redeemAccount?.vendorSessionId ? (
      <XingchiRedeemDialog key={redeemAccount.vendorSessionId} vendorSessionId={redeemAccount.vendorSessionId}
        email={redeemAccount.email} label={redeemAccount.email ?? redeemAccount.label ?? "Xingchi vendor account"}
        onClose={() => setRedeemAccount(null)} />
    ) : null}
    </>
  );
}
