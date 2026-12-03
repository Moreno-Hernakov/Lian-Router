/**
 * One xingchi account's vendor statistics.
 *
 * The three panels mirror the vendor dashboard: dedicated weekly quota,
 * today's rebate ladder, and the lucky-wheel / blind-box counters. The values
 * are served already reduced by the console route; this file only formats and
 * lays them out, so the dialog and the vendor's own page cannot disagree about
 * which tier was reached.
 */
import { Gift, Loader2, RefreshCw, Ticket, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Inline } from "../../components/ui/inline";
import type { ApiErrorShape } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers";
import {
  useXingchiAccountStats,
  type XingchiAccountAuth,
  type XingchiAccountStats,
  type XingchiDedicatedGroup,
  type XingchiDedicatedQuota,
  type XingchiRebates,
  type XingchiWheel,
} from "../../lib/hooks/quota";

function formatAmount(value: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

/** Vendor timestamps carry +08:00; the reference wording is Beijing time. */
function formatBeijing(iso: string | null, withClock: boolean): string {
  if (iso === null) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleString("en-GB", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "short",
    day: "2-digit",
    ...(withClock ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function ProgressBar({ pct, complete }: { readonly pct: number; readonly complete: boolean }): ReactNode {
  return (
    <div
      style={{
        height: "6px",
        borderRadius: "999px",
        background: "var(--surface-muted)",
        overflow: "hidden",
      }}
      role="progressbar"
      aria-valuenow={Math.round(clampPct(pct))}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        style={{
          height: "100%",
          width: `${clampPct(pct)}%`,
          borderRadius: "999px",
          background: complete ? "var(--status-success)" : "var(--accent)",
          transition: "width 400ms ease",
        }}
      />
    </div>
  );
}

function Panel({
  title,
  icon,
  children,
}: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        padding: "12px 14px",
        border: "1px solid var(--inner-border)",
        borderRadius: "10px",
        background: "var(--surface-2)",
      }}
    >
      <Inline gap="8px" align="center">
        <span style={{ color: "var(--text-secondary)", display: "inline-flex" }}>{icon}</span>
        <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>{title}</span>
      </Inline>
      {children}
    </section>
  );
}

function DedicatedGroupRow({ group }: { readonly group: XingchiDedicatedGroup }): ReactNode {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
      <Inline justify="space-between" align="baseline">
        <span style={{ fontSize: "12.5px", fontWeight: 500, color: "var(--text-primary)" }}>
          {group.name}
        </span>
        <span style={{ fontSize: "11.5px", color: "var(--text-secondary)", fontVariantNumeric: "tabular-nums" }}>
          {formatAmount(group.spent)} per {formatAmount(group.limit)} spent
        </span>
      </Inline>
      <ProgressBar pct={group.pct} complete={group.limit > 0 && group.spent >= group.limit} />
      <Inline justify="space-between" align="baseline" gap="8px">
        <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
          {formatAmount(group.weekSpent)} spent this week
        </span>
        <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{group.nextTierText}</span>
      </Inline>
    </div>
  );
}

function DedicatedPanel({ quota }: { readonly quota: XingchiDedicatedQuota }): ReactNode {
  return (
    <Panel title="Dedicated Quota" icon={<Wallet size={14} />}>
      <Inline justify="space-between" align="baseline">
        <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Available now</span>
        <span style={{ fontSize: "18px", fontWeight: 700, color: "var(--text-primary)", fontVariantNumeric: "tabular-nums" }}>
          {formatAmount(quota.available)}
        </span>
      </Inline>
      <p style={{ margin: 0, fontSize: "11.5px", color: "var(--text-secondary)" }}>
        Vendor-reported quota; separate from the main balance and total recharged.
      </p>
      <p style={{ margin: 0, fontSize: "11.5px", color: "var(--text-tertiary)" }}>
        Resets every Monday at 00:00 Beijing time. Next reset: {formatBeijing(quota.nextResetAt, true)} (Beijing time)
      </p>
      {quota.groups.length === 0 ? (
        <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
          No dedicated group is enabled for this account.
        </span>
      ) : (
        quota.groups.map((group) => <DedicatedGroupRow key={group.name} group={group} />)
      )}
    </Panel>
  );
}

function RebatePanel({ rebates }: { readonly rebates: XingchiRebates }): ReactNode {
  const next = rebates.tiers.find((tier) => !tier.reached) ?? null;
  const pct = next !== null && next.spend > 0 ? (rebates.spentToday / next.spend) * 100 : 100;
  return (
    <Panel title="Spend More, Earn More" icon={<Gift size={14} />}>
      <Inline justify="space-between" align="baseline">
        <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Rebated today</span>
        <span style={{ fontSize: "16px", fontWeight: 700, color: "var(--status-success)", fontVariantNumeric: "tabular-nums" }}>
          +{formatAmount(rebates.todayAmount)}
        </span>
      </Inline>
      <ProgressBar pct={pct} complete={next === null} />
      <Inline justify="space-between" align="baseline" gap="8px">
        <span style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>
          Spent today {formatAmount(rebates.spentToday)}
        </span>
        <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{rebates.nextTierText}</span>
      </Inline>
      <Inline gap="4px" wrap>
        {rebates.tiers.map((tier) => (
          <span
            key={tier.spend}
            title={tier.reached ? "Reached today" : "Not reached yet"}
            style={{
              fontSize: "11px",
              fontVariantNumeric: "tabular-nums",
              padding: "2px 6px",
              borderRadius: "6px",
              border: `1px solid ${tier.reached ? "var(--status-success)" : "var(--border)"}`,
              background: tier.reached
                ? "color-mix(in srgb, var(--status-success) 14%, transparent)"
                : "var(--surface-1)",
              color: tier.reached ? "var(--status-success)" : "var(--text-tertiary)",
            }}
          >
            {formatAmount(tier.spend)} → {formatAmount(tier.reward)}
          </span>
        ))}
      </Inline>
      <p style={{ margin: 0, fontSize: "11px", color: "var(--text-tertiary)" }}>
        Only today&apos;s spend counts; resets at {formatBeijing(rebates.resetsAt, true)}.
      </p>
    </Panel>
  );
}

function WheelPanel({ wheel }: { readonly wheel: XingchiWheel }): ReactNode {
  return (
    <Panel title="Lucky Wheel · Blind Box" icon={<Ticket size={14} />}>
      <p style={{ margin: 0, fontSize: "11.5px", color: "var(--text-tertiary)" }}>
        Every 500 balance spent earns 1 spin; landing on &quot;Blind box +1&quot; lets you open a blind box.
      </p>
      <ProgressBar pct={wheel.spendProgress} complete={wheel.spins > 0} />
      <Inline justify="space-between" align="baseline" gap="8px">
        <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{wheel.nextSpinText}</span>
        <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
          Resets at {formatBeijing(wheel.resetsAt, true)}
        </span>
      </Inline>
      <Inline gap="8px">
        <Badge tone={wheel.spins > 0 ? "ok" : "default"}>{wheel.spins} spins · Spin</Badge>
        <Badge tone={wheel.boxes > 0 ? "accent" : "default"}>{wheel.boxes} boxes · Open</Badge>
      </Inline>
    </Panel>
  );
}

/** The three panels; pure so a static render can assert the wording. */
export function XingchiStatsPanels({ stats, dedicatedOnly = false }: {
  readonly stats: XingchiAccountStats;
  readonly dedicatedOnly?: boolean;
}): ReactNode {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "2px 0" }}>
      <DedicatedPanel quota={stats.dedicatedQuota} />
      {!dedicatedOnly ? <RebatePanel rebates={stats.rebates} /> : null}
      {!dedicatedOnly ? <WheelPanel wheel={stats.wheel} /> : null}
    </div>
  );
}

/**
 * Reads and renders one account's vendor statistics.
 *
 * A dead session is called out as `needs_login` — the fix is re-importing the
 * account in the browser, and "retry" would only burn the same dead token.
 */
export function XingchiStatsDialog({
  open,
  email,
  auth,
  label,
  onClose,
  dedicatedOnly = false,
}: {
  readonly open: boolean;
  readonly email: string | null;
  readonly auth: XingchiAccountAuth;
  readonly label: string;
  readonly onClose: () => void;
  readonly dedicatedOnly?: boolean;
}): ReactNode {
  const sessionLinked = auth === "session" && email !== null;
  const stats = useXingchiAccountStats(open && sessionLinked ? email : null);
  const error = stats.error as ApiErrorShape | null;
  const needsLogin = error?.code === "needs_login";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Vendor statistics"
      description={`Quota, rebates and lucky-wheel state for ${label}`}
      width={620}
      footer={
        <Button
          variant="secondary"
          size="sm"
          icon={
            stats.isFetching ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />
          }
          disabled={stats.isFetching || !sessionLinked}
          onClick={() => void stats.refetch()}
        >
          Refresh
        </Button>
      }
    >
      {!sessionLinked ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            padding: "12px 14px",
            border: "1px solid var(--inner-border)",
            borderRadius: "10px",
            background: "var(--surface-2)",
          }}
        >
          <Inline gap="8px">
            <Badge tone="warn">session not linked</Badge>
            <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
              {label}
            </span>
          </Inline>
          <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)" }}>
            Vendor session required for quota/welfare/lottery — import the dashboard session for
            this email. The stored API key only authenticates inference, not the vendor&apos;s
            account reads.
          </p>
        </div>
      ) : null}
      {sessionLinked && stats.isPending && open ? (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12px",
            color: "var(--text-secondary)",
          }}
        >
          <Loader2 size={13} className="animate-spin" /> Reading vendor statistics…
        </span>
      ) : null}
      {sessionLinked && error !== null && !stats.isPending ? (
        <p style={{ margin: 0, fontSize: "12px", color: "var(--error)" }}>
          {needsLogin
            ? "This account's session expired. Re-import it from the browser, then retry."
            : getErrorMessage(error, "The vendor statistics could not be read.")}
        </p>
      ) : null}
      {sessionLinked && stats.data !== undefined ? <XingchiStatsPanels stats={stats.data} dedicatedOnly={dedicatedOnly} /> : null}
    </Dialog>
  );
}
