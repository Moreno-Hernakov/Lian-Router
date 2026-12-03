import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import type { ApiErrorShape } from "../../lib/api";
import { cancelXingchiKeyCreationFlow, useReconnectXingchiVendorSession, useXingchiKeyCreationFlow } from "../../lib/hooks/xingchi-key-creation";
import { createXingchiReconnectLifecycle, xingchiReconnectIdentity, type XingchiReconnectLifecycle } from "./xingchi-reconnect";
import { xingchiSessionError } from "./xingchi-session-errors";
import { XingchiRemoteBrowser } from "./XingchiRemoteBrowser";

const TERMINAL: Readonly<Record<string, true>> = { complete: true, failed: true, cancelled: true, expired: true };
const STATUS_COPY: Readonly<Record<string, string>> = {
  starting: "Opening the browser…",
  awaiting_login: "Finish signing in with the same account in the browser window.",
  validating: "Verifying the saved session…",
  verification_required: "Complete the requested verification in the browser window.",
  ready: "Session verified — finishing…",
  complete: "Refreshing saved session and account balances…",
};

export function XingchiReconnectDialog({ sessionId, email, onClose, onComplete, remoteBrowserEnabled = false }: {
  readonly sessionId: string;
  readonly email: string;
  readonly onClose: () => void;
  readonly onComplete: () => Promise<void>;
  readonly remoteBrowserEnabled?: boolean;
}): ReactNode {
  const reconnect = useReconnectXingchiVendorSession();
  const lifecycleRef = useRef<XingchiReconnectLifecycle | null>(null);
  if (lifecycleRef.current === null) {
    lifecycleRef.current = createXingchiReconnectLifecycle(() => reconnect.mutateAsync({ sessionId }), cancelXingchiKeyCreationFlow);
  }
  const lifecycle = lifecycleRef.current;
  const [flowId, setFlowId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const completionStarted = useRef(false);
  const callbacks = useRef({ onClose, onComplete });
  callbacks.current = { onClose, onComplete };
  const query = useXingchiKeyCreationFlow(flowId);
  const flow = query.data;
  const identity = xingchiReconnectIdentity(flow, sessionId);

  useEffect(() => {
    const detach = lifecycle.attach();
    void lifecycle.begin().then((start) => {
      if (!lifecycle.isClosed()) setFlowId(start.flowId);
    }).catch((failure: ApiErrorShape) => {
      if (!lifecycle.isClosed()) setError(xingchiSessionError("reconnect", failure).text);
    });
    return detach;
  }, [lifecycle]);

  useEffect(() => {
    if (flow && TERMINAL[flow.status]) lifecycle.finish();
    if (identity !== "verified" || completionStarted.current || lifecycle.isClosed()) return;
    completionStarted.current = true;
    setCompleting(true);
    void callbacks.current.onComplete().then(() => callbacks.current.onClose()).catch(() => {
      setError("The session reconnected, but refreshing the dashboard failed. Close and refresh the page.");
      setCompleting(false);
    });
  }, [flow, identity, lifecycle]);

  const close = () => {
    if (closing || completing) return;
    if (cancelFailed) { callbacks.current.onClose(); return; }
    setClosing(true);
    void lifecycle.close().then(() => callbacks.current.onClose()).catch(() => {
      setError("The sign-in window could not be cancelled. Close the browser window, then try closing this dialog again.");
      setCancelFailed(true);
      setClosing(false);
    });
  };
  const terminalFailure = flow && TERMINAL[flow.status] && flow.status !== "complete";
  const visibleError = error ?? (query.isError ? xingchiSessionError("reconnect", query.error).text
    : identity === "invalid" ? xingchiSessionError("reconnect", { status: 409, message: "", code: "identity_mismatch" }).text
    : terminalFailure ? xingchiSessionError("reconnect", { status: 0, message: "", code: flow.errorCode ?? flow.status }).text : null);

  return (
    <Dialog open onClose={close} title={`Reconnect ${email}`} description={remoteBrowserEnabled ? "Sign in with the same saved vendor account in the browser running on this server. A different account is rejected; no API key is created." : "Sign in with the same saved vendor account in the local browser. A different account is rejected; no API key is created."}>
      <div style={{ display: "grid", gap: "12px", padding: "4px 0" }}>
        {visibleError ? <p role="alert" style={{ margin: 0, fontSize: "12px", color: "var(--red)" }}>{visibleError}</p> : (
          <p role="status" style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)" }}>{flow ? STATUS_COPY[flow.status] ?? "Waiting for the vendor…" : "Opening the browser…"}</p>
        )}
        {remoteBrowserEnabled && flowId !== null && flow !== undefined
          && (flow.status === "awaiting_login" || flow.status === "verification_required") ? (
          <XingchiRemoteBrowser flowId={flowId} active />
        ) : null}
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          {query.isError ? <Button size="sm" disabled={closing || completing || query.isFetching} onClick={() => void query.refetch()}>Retry status</Button> : null}
          <Button size="sm" disabled={closing || completing} onClick={close}>{closing ? "Cancelling…" : cancelFailed || (flow && TERMINAL[flow.status]) ? "Close" : "Cancel"}</Button>
        </div>
      </div>
    </Dialog>
  );
}
