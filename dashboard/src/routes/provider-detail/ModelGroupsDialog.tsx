/**
 * Inferred model groups for one provider's accounts.
 *
 * xingchiapi.com sells API keys in groups (an "openai" key, an "anthropic"
 * key), and the vendor exposes no group field: only each key's `/v1/models`
 * answer says what it can serve. This dialog shows that inference plainly —
 * the group is derived from the model ids, not reported by the vendor — and
 * gives each key its own "Sync" action so two keys on one login can be kept
 * honest without re-reading the whole provider.
 */
import { Layers, Loader2, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { EmptyState } from "../../components/ui/state";
import { Inline } from "../../components/ui/inline";
import type { ModelGroup } from "../../lib/contracts";
import { getErrorMessage } from "../../lib/helpers";

export interface ModelGroupsDialogProps {
  readonly open: boolean;
  readonly groups: readonly ModelGroup[];
  /** Group rows are still loading; renders a quiet placeholder, not an empty state. */
  readonly pending: boolean;
  readonly error?: unknown;
  readonly syncingAccountId?: string | null;
  readonly onSyncAccount: (accountId: string) => void;
  readonly onClose: () => void;
}

function GroupSection({
  group,
  syncingAccountId,
  onSyncAccount,
}: {
  readonly group: ModelGroup;
  readonly syncingAccountId?: string | null;
  readonly onSyncAccount: (accountId: string) => void;
}): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "10px 12px",
        border: "1px solid var(--border)",
        borderRadius: "8px",
      }}
    >
      <Inline gap="8px" style={{ justifyContent: "space-between" }}>
        <Inline gap="8px">
          <Layers size={14} />
          <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>
            {group.label}
          </span>
          <Badge tone="info">{group.group}</Badge>
        </Inline>
        <Inline gap="6px">
          <Badge tone="disabled">
            {group.modelIds.length} model{group.modelIds.length === 1 ? "" : "s"}
          </Badge>
          <Badge tone={group.keyCount > 0 ? "ok" : "warn"}>
            {group.keyCount} key{group.keyCount === 1 ? "" : "s"}
          </Badge>
        </Inline>
      </Inline>
      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
        {group.accounts.map((account) => (
          <div
            key={account.id}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              padding: "6px 8px",
              borderRadius: "6px",
              background: "var(--surface-muted)",
            }}
          >
            <Inline gap="8px" style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: "12.5px", fontWeight: 500, color: "var(--text-primary)" }}>
                {account.label}
                {account.email !== null ? (
                  <span style={{ color: "var(--text-tertiary)", fontWeight: 400 }}>
                    {" "}
                    · {account.email}
                  </span>
                ) : null}
              </span>
              <Inline gap="6px">
                <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
                  {account.modelIds.length} model{account.modelIds.length === 1 ? "" : "s"}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={syncingAccountId === account.id}
                  onClick={() => onSyncAccount(account.id)}
                >
                  <Inline gap="5px">
                    <RefreshCw
                      size={11}
                      className={syncingAccountId === account.id ? "animate-spin" : ""}
                    />
                    Sync
                  </Inline>
                </Button>
              </Inline>
            </Inline>
            <Inline gap="4px" style={{ flexWrap: "wrap" }}>
              {account.modelIds.length === 0 ? (
                <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
                  not synced yet — routing treats this key as serving every provider model
                </span>
              ) : (
                account.modelIds.map((modelId) => (
                  <span
                    key={modelId}
                    style={{
                      fontSize: "11px",
                      padding: "1px 6px",
                      borderRadius: "999px",
                      border: "1px solid var(--border)",
                      color: "var(--text-secondary)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {modelId}
                  </span>
                ))
              )}
            </Inline>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Presentational dialog: data in, rows out. The fetching wrapper lives in ProviderDetail. */
/** The dialog body, exported so a server render can assert its rows without a portal. */
export function ModelGroupsContent({
  groups,
  pending,
  error,
  syncingAccountId,
  onSyncAccount,
}: Omit<ModelGroupsDialogProps, "open" | "onClose">): ReactNode {
  if (pending) {
    return (
      <Inline gap="8px" style={{ padding: "12px 4px" }}>
        <Loader2 size={14} className="animate-spin" />
        <span style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
          Reading account catalogs…
        </span>
      </Inline>
    );
  }
  if (error) {
    return (
      <p style={{ margin: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
        {getErrorMessage(error, "Failed to load model groups")}
      </p>
    );
  }
  if (groups.length === 0) {
    return (
      <EmptyState
        title="No keys to group yet"
        message="Add an account, then sync it to record which models its key can serve."
      />
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {groups.map((group) => (
        <GroupSection
          key={group.group}
          group={group}
          syncingAccountId={syncingAccountId}
          onSyncAccount={onSyncAccount}
        />
      ))}
      <p style={{ margin: 0, fontSize: "11px", color: "var(--text-tertiary)" }}>
        Group names are inferred from model family (claude → anthropic, gpt/o* → openai, gemini →
        google). A key that has never been synced stays eligible for every provider model, so
        routing cannot strand it.
      </p>
    </div>
  );
}

export function ModelGroupsDialog({
  open,
  groups,
  pending,
  error,
  syncingAccountId,
  onSyncAccount,
  onClose,
}: ModelGroupsDialogProps): ReactNode {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Model groups"
      description="Groups inferred from each key's own model list; the vendor reports no group field."
      width={640}
    >
      <ModelGroupsContent
        groups={groups}
        pending={pending}
        error={error}
        syncingAccountId={syncingAccountId}
        onSyncAccount={onSyncAccount}
      />
    </Dialog>
  );
}
