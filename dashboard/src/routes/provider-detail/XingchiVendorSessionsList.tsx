import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { XingchiVendorSessionResponse } from "../../lib/hooks/quota";
import type { ApiErrorShape } from "../../lib/api";
import type { XingchiKeyImportResponse } from "../../lib/hooks/xingchi-key-creation";
import { useDeleteXingchiVendorSession } from "../../lib/hooks/xingchi-key-creation";
import { XingchiImportOutcome } from "./XingchiImportOutcome";
import { XingchiReconnectDialog } from "./XingchiReconnectDialog";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { xingchiSessionError, type XingchiSessionErrorView } from "./xingchi-session-errors";
import { createXingchiSessionGuard } from "./xingchi-reconnect";
import { ChevronRight } from "lucide-react";
import { Badge } from "../../components/ui/badge";
import type { ProviderAccountResponse } from "../../lib/contracts";
import { groupXingchiVendorAccounts } from "./xingchi-vendor-accounts";
import { XingchiImportKeysDialog } from "./XingchiImportKeysDialog";

type Outcome = XingchiKeyImportResponse;
type Operation = "import" | "reconnect" | "delete";

/**
 * One vendor-session row's action surface.
 *
 * All mutating operations (import, reconnect, delete) serialize through one
 * synchronous ref: the UI deliberately runs at most one vendor-session
 * operation at a time, so a pending operation disables every row's buttons and
 * rejects a second `run` call regardless of which row started it.
 */
export function XingchiVendorSessionsList({ sessions, providerAccounts = [], renderAccounts, accountsLoading = false, localAllowed, browserAvailable, remoteBrowserEnabled = false, onCreateKey, onImport, onReconnectComplete, onBusyChange }: {
  readonly sessions: readonly XingchiVendorSessionResponse[];
  readonly providerAccounts?: readonly ProviderAccountResponse[];
  readonly renderAccounts?: (accounts: readonly ProviderAccountResponse[]) => ReactNode;
  readonly accountsLoading?: boolean;
  readonly localAllowed: boolean;
  readonly browserAvailable: boolean;
  readonly remoteBrowserEnabled?: boolean;
  readonly onCreateKey: (sessionId: string) => void;
  readonly onImport: (sessionId: string, keyIds: readonly string[]) => Promise<XingchiKeyImportResponse>;
  readonly onReconnectComplete: () => Promise<void>;
  readonly onBusyChange?: (busy: boolean) => void;
}): ReactNode {
  const regionId = useId();
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});
  const grouped = groupXingchiVendorAccounts(sessions, providerAccounts);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [errorViews, setErrorViews] = useState<Readonly<Record<string, XingchiSessionErrorView>>>({});
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [deleteTarget, setDeleteTarget] = useState<XingchiVendorSessionResponse | null>(null);
  const [reconnectTarget, setReconnectTarget] = useState<XingchiVendorSessionResponse | null>(null);
  const [importTarget, setImportTarget] = useState<XingchiVendorSessionResponse | null>(null);
  const importPending = useRef(false);
  const guardRef = useRef<{ acquire: () => boolean; release: () => void } | null>(null);
  if (guardRef.current === null) guardRef.current = createXingchiSessionGuard();
  const guard = guardRef.current;
  const deleting = useRef(false);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;
  useEffect(() => () => busyCallback.current?.(false), []);
  const acquire = (next: Operation) => {
    if (!guard.acquire()) return false;
    setOperation(next);
    busyCallback.current?.(true);
    return true;
  };
  const release = () => {
    guard.release();
    setOperation(null);
    busyCallback.current?.(false);
  };

  const doDelete = useDeleteXingchiVendorSession();

  const busy = importingId !== null || operation !== null;

  const setError = (sessionId: string, view: { text: string; suggestReconnect: boolean; retryable: boolean }) => {
    setOutcomes((current) => {
      const { [sessionId]: _dropped, ...rest } = current;
      return rest;
    });
    setErrorViews((current) => ({ ...current, [sessionId]: view }));
  };

  const runImport = (sessionId: string): void => {
    const target = sessions.find((session) => session.id === sessionId && session.status === "connected");
    if (!target || !acquire("import")) return;
    setImportTarget(target);
  };

  const importSelected = async (keyIds: readonly string[]) => {
    if (!importTarget || importPending.current || keyIds.length === 0) return;
    const sessionId = importTarget.id;
    importPending.current = true;
    setImportingId(sessionId);
    try {
      const response = await onImport(sessionId, keyIds);
      setErrorViews((current) => {
        const { [sessionId]: _cleared, ...rest } = current;
        return rest;
      });
      setOutcomes((current) => ({ ...current, [sessionId]: response }));
      setImportTarget(null);
      release();
    } catch (error) {
      setError(sessionId, xingchiSessionError("import", error as ApiErrorShape));
      throw error;
    } finally {
      importPending.current = false;
      setImportingId(null);
    }
  };

  const runReconnect = (sessionId: string): void => {
    const target = sessions.find((session) => session.id === sessionId);
    if (!target || !acquire("reconnect")) return;
    setReconnectTarget(target);
  };

  const runDelete = (sessionId: string): void => {
    const target = sessions.find((session) => session.id === sessionId);
    if (!target || !acquire("delete")) return;
    setDeleteTarget(target);
  };

  const confirmDelete = (sessionId: string): Promise<unknown> => {
    if (deleting.current || deleteTarget?.id !== sessionId) return Promise.reject(new Error("Please wait for the current operation."));
    deleting.current = true;
    setErrorViews((current) => {
      const { [sessionId]: _dropped, ...rest } = current;
      return rest;
    });
    return doDelete.mutateAsync({ sessionId })
      .catch((error: ApiErrorShape) => {
        setError(sessionId, xingchiSessionError("delete", error));
        throw new Error(xingchiSessionError("delete", error).text);
      })
      .finally(() => {
        deleting.current = false;
      });
  };
  if (sessions.length === 0 && grouped.unlinked.length === 0 && !deleteTarget && !reconnectTarget && !importTarget) return null;
  return (
    <section aria-label="Linked Xingchi vendor accounts" style={{ borderBottom: "1px solid var(--inner-border)", paddingBottom: "12px", display: "grid", gap: "8px" }}>
      <h3 style={{ margin: 0, fontSize: "12px", fontWeight: 650 }}>Vendor accounts</h3>
      {sessions.map((session) => (
        <div key={session.id} style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
            <Button
              variant="ghost"
              aria-expanded={expanded[session.id] === true}
              aria-controls={`${regionId}-${session.id}`}
              onClick={() => setExpanded((current) => ({ ...current, [session.id]: !current[session.id] }))}
              style={{ minWidth: 0, height: "auto", justifyContent: "flex-start", flexWrap: "wrap", padding: "6px 0" }}
            >
              <ChevronRight size={14} aria-hidden="true" style={{ transform: expanded[session.id] ? "rotate(90deg)" : undefined }} />
              <span style={{ overflowWrap: "anywhere", textAlign: "left" }}>{session.email}</span>
              <Badge tone={session.status === "connected" ? "ok" : "warn"}>{session.status === "connected" ? "Connected" : "Sign-in required"}</Badge>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>{accountsLoading ? "Loading keys…" : `${grouped.bySession.get(session.id)?.length ?? 0} API keys`}</span>
            </Button>
            {localAllowed ? (
              <span style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {session.status === "connected" ? (
                  <>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => runImport(session.id)}>
                      {operation === "import" && importingId === session.id ? "Importing…" : "Import Existing Keys"}
                    </Button>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => { if (guard.acquire()) { guard.release(); onCreateKey(session.id); } }}>Create API Key</Button>
                  </>
                ) : null}
                {browserAvailable ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => runReconnect(session.id)}
                    title={session.status === "connected" ? "Refresh this session's sign-in" : "Sign in again for this saved session"}
                  >
                    Reconnect
                  </Button>
                ) : null}
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => runDelete(session.id)} title="Delete the local saved session only">
                  Hapus
                </Button>
              </span>
            ) : null}
          </div>
          {outcomes[session.id] ? (
            <XingchiImportOutcome
              response={outcomes[session.id]!}
              onRetry={() => runImport(session.id)}
              retryPending={busy}
            />
          ) : null}
          {errorViews[session.id] ? (
            <span role="alert" style={{ display: "block", width: "100%", fontSize: "11px", color: "var(--danger-text, var(--text-primary))" }}>
              {errorViews[session.id]!.text}
              {errorViews[session.id]!.suggestReconnect && browserAvailable ? (
                <>
                  {" "}
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => runReconnect(session.id)}>Reconnect</Button>
                </>
              ) : null}
            </span>
          ) : null}
          <div id={`${regionId}-${session.id}`} hidden={!expanded[session.id]}>
            {expanded[session.id] ? (
              grouped.bySession.get(session.id)!.length > 0
                ? renderAccounts?.(grouped.bySession.get(session.id)!)
                : <p style={{ margin: "4px 0 8px", fontSize: "12px", color: "var(--text-secondary)" }}>{accountsLoading ? "Loading saved API keys…" : "No saved API keys for this vendor account. Import existing keys or create a new key."}</p>
            ) : null}
          </div>
        </div>
      ))}
      {grouped.unlinked.length > 0 ? (
        <details>
          <summary style={{ cursor: "pointer", padding: "8px 0", fontSize: "12px", fontWeight: 600 }}>Unlinked API keys ({grouped.unlinked.length})</summary>
          {renderAccounts?.(grouped.unlinked)}
        </details>
      ) : null}
      {importTarget ? (
        <XingchiImportKeysDialog
          key={importTarget.id}
          sessionId={importTarget.id}
          email={importTarget.email}
          busy={importingId !== null}
          onImport={importSelected}
          onClose={() => {
            if (importPending.current) return;
            setImportTarget(null);
            release();
          }}
        />
      ) : null}
      {reconnectTarget ? (
        <XingchiReconnectDialog
          sessionId={reconnectTarget.id}
          email={reconnectTarget.email}
          remoteBrowserEnabled={remoteBrowserEnabled}
          onComplete={async () => {
            await onReconnectComplete();
            const sessionId = reconnectTarget.id;
            setErrorViews((current) => {
              const { [sessionId]: _cleared, ...rest } = current;
              return rest;
            });
            setOutcomes((current) => {
              const { [sessionId]: _cleared, ...rest } = current;
              return rest;
            });
          }}
          onClose={() => {
            setReconnectTarget(null);
            release();
          }}
        />
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          open
          danger
          title={`Hapus sesi ${deleteTarget.email}?`}
          message="Hanya sesi dashboard yang tersimpan secara lokal yang dihapus. Akun vendor, API key di vendor, dan kredensial API key yang sudah diimpor tetap utuh. Saldo dan check-in memerlukan sesi yang dihubungkan kembali."
          confirmLabel="Hapus sesi lokal"
          onClose={() => { if (deleting.current) return; setDeleteTarget(null); release(); }}
          onConfirm={() => confirmDelete(deleteTarget.id)}
        />
      ) : null}
    </section>
  );
}
