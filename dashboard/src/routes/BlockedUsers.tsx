// Console page: addresses refused shared access.
//
// Restored from the deployed console build (`BlockedUsers-545d05f112.js`): the
// list, its copy, the table markup, and the key/reason columns are the shipped
// page. The add form and the console-API wire calls are this repository's; the
// dialog, buttons, and state primitives are the shared ones.

import { useState, type FormEvent, type ReactNode } from "react";
import { LockOpen, Plus, RefreshCw, ShieldBan } from "lucide-react";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/state";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useBlockedIps, useBlockIp, useUnblockIp, type BlockedIp } from "../lib/hooks/share-blocks";
import { getErrorMessage } from "../lib/helpers";

function fmtWhen(value: string | null): string {
  if (value === null) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString();
}

export default function BlockedUsers() {
  const blocks = useBlockedIps();
  const block = useBlockIp();
  const unblock = useUnblockIp();
  const [pending, setPending] = useState<BlockedIp | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [releaseAt, setReleaseAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const closeAdd = () => {
    setAddOpen(false);
    setTarget("");
    setReason("");
    setReleaseAt("");
    setFormError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    try {
      await block.mutateAsync({
        ip: target.trim(),
        ...(reason.trim().length > 0 ? { reason: reason.trim() } : {}),
        releaseAt: releaseAt.length > 0 ? new Date(releaseAt).toISOString() : null,
      });
      closeAdd();
    } catch (error) {
      setFormError(getErrorMessage(error, "Block was refused"));
    }
  };

  const rows: readonly BlockedIp[] = blocks.data ?? [];
  let body: ReactNode;
  if (blocks.isPending && blocks.data === undefined) {
    body = <LoadingState label="Loading blocked addresses…" />;
  } else if (blocks.isError) {
    body = (
      <ErrorState
        message={getErrorMessage(blocks.error, "Failed to load blocked addresses")}
        onRetry={() => void blocks.refetch()}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        title="No blocked addresses"
        message="Blocking an address from this page stops enrollment and revokes its live share keys."
        icon={<ShieldBan size={20} />}
      />
    );
  } else {
    body = (
      <table className="blocked-table">
        <thead>
          <tr>
            <th>Client IP</th>
            <th>Key</th>
            <th>Reason</th>
            <th>Blocked</th>
            <th>Expires</th>
            <th style={{ textAlign: "right" }}>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((entry) => (
            <tr key={entry.id}>
              <td>
                <div>
                  <div className="blocked-ip">{entry.ip}</div>
                  <div className="blocked-meta">{entry.ipKey}</div>
                </div>
              </td>
              <td>{entry.label ?? <span className="blocked-meta">—</span>}</td>
              <td>{entry.reason ?? <span className="blocked-meta">—</span>}</td>
              <td className="blocked-meta">{fmtWhen(entry.createdAt)}</td>
              <td className="blocked-meta">{fmtWhen(entry.releaseAt)}</td>
              <td style={{ textAlign: "right" }}>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<LockOpen size={12} />}
                  loading={unblock.isPending && unblock.variables === entry.id}
                  onClick={() => setPending(entry)}
                >
                  Unblock
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div className="blocked-shell">
      <div className="card-solid">
        <div
          className="card-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "14px 16px",
          }}
        >
          <div>
            <strong style={{ fontSize: "13.5px" }}>Blocked users</strong>
            <div style={{ fontSize: "11.5px", color: "var(--text-tertiary)", marginTop: "2px" }}>
              Addresses refused shared access. Blocking revokes every live key issued to the
              address; unblocking lets it enroll again.
            </div>
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw size={12} />}
              onClick={() => void blocks.refetch()}
            >
              Refresh
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={12} />}
              onClick={() => setAddOpen(true)}
            >
              Block address
            </Button>
          </div>
        </div>
        <div className="card-body-content">{body}</div>
      </div>

      <Dialog
        open={addOpen}
        onClose={closeAdd}
        title="Block an address"
        description="Refuse an IP address or CIDR range shared access. Live child keys issued to it are revoked."
      >
        <form className="blocked-form" onSubmit={(event) => void submit(event)}>
          <Input
            label="IP or CIDR"
            hint="203.0.113.9 or 203.0.113.0/24"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            required
            autoFocus
          />
          <Input
            label="Reason"
            hint="Optional"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={240}
          />
          <Input
            label="Expires"
            hint="Optional; blank keeps the block until released"
            type="datetime-local"
            value={releaseAt}
            onChange={(event) => setReleaseAt(event.target.value)}
          />
          {formError !== null ? (
            <div role="alert" style={{ color: "var(--red)", fontSize: "12px" }}>
              {formError}
            </div>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <Button variant="ghost" size="sm" onClick={closeAdd}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              loading={block.isPending}
              disabled={target.trim().length === 0}
            >
              Block
            </Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={pending !== null}
        title="Unblock this address?"
        message={
          pending
            ? `Allow ${pending.ip} to enroll in shared access again? Existing revoked keys stay revoked; the address must request a new key.`
            : ""
        }
        confirmLabel="Unblock"
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending) return;
          await unblock.mutateAsync(pending.id);
          setPending(null);
        }}
      />
    </div>
  );
}
