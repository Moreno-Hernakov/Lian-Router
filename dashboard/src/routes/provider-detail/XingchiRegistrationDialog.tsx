import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { queryKeys } from "../../lib/query-keys";
import { registerXingchiAccount, useXingchiKeyCreationFlow, cancelXingchiKeyCreationFlow } from "../../lib/hooks/xingchi-key-creation";
import { createRegistrationCancellation, handoffRegisteredSession, registrationError, verifiedRegistration } from "./xingchi-registration";
import { XingchiRegistrationPromotion } from "./XingchiRegistrationPromotion";
import { XingchiRemoteBrowser } from "./XingchiRemoteBrowser";

export function XingchiRegistrationDialog({ onClose, onCreateKey, remoteBrowserEnabled = false }: {
  readonly onClose: () => void;
  readonly onCreateKey: (vendorSessionId: string) => void;
  readonly remoteBrowserEnabled?: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const closedRef = useRef(false);
  const flowIdRef = useRef<string | null>(null);
  const submittingRef = useRef(false);
  const releasingRef = useRef(false);
  const cancellationRef = useRef<((id: string) => Promise<void>) | null>(null);
  if (cancellationRef.current === null) cancellationRef.current = createRegistrationCancellation(cancelXingchiKeyCreationFlow);
  const cancelRegistration = cancellationRef.current;
  const flow = useXingchiKeyCreationFlow(flowId);
  const mountEpochRef = useRef(0);

  useEffect(() => {
    closedRef.current = false;
    const epoch = ++mountEpochRef.current;
    return () => {
      queueMicrotask(() => {
        if (mountEpochRef.current !== epoch) return;
        closedRef.current = true;
        const id = flowIdRef.current;
        if (id) void cancelRegistration(id).catch(() => undefined);
      });
    };
  }, [cancelRegistration]);

  const status = flow.data?.status;
  const awaitingVendor = status === "starting" || status === "awaiting_login" || status === "validating";
  const verificationRequired = status === "verification_required";
  const failed = status === "failed" || status === "cancelled" || status === "expired" || flow.isError;
  const verified = verifiedRegistration(flowId, flow.data, failed);

  useEffect(() => {
    if (verified) void queryClient.invalidateQueries({ queryKey: queryKeys.quota.xingchiVendorSessions() });
  }, [verified?.flowId, verified?.sessionId, queryClient]);

  const close = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    const id = flowIdRef.current;
    if (id) void cancelRegistration(id).catch(() => undefined);
    flowIdRef.current = null;
    setFlowId(null);
    setPassword("");
    setConfirmPassword("");
    onClose();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || closedRef.current) return;
    const error = registrationError(email, password, confirmPassword);
    if (error) { setFormError(error); return; }
    submittingRef.current = true;
    setFormError(null);
    setStartError(null);
    setSubmitting(true);
    const credentials = { email: email.trim(), password, confirmPassword };
    setPassword("");
    setConfirmPassword("");
    try {
      const response = await registerXingchiAccount(credentials);
      if (closedRef.current) {
        void cancelRegistration(response.flowId).catch(() => undefined);
        return;
      }
      flowIdRef.current = response.flowId;
      setFlowId(response.flowId);
    } catch {
      if (!closedRef.current) setStartError("Registration could not be started. Close this dialog and try again.");
    } finally {
      submittingRef.current = false;
      if (!closedRef.current) setSubmitting(false);
    }
  };

  const createKey = async () => {
    if (!verified || releasingRef.current || closedRef.current) return;
    releasingRef.current = true;
    setReleasing(true);
    setStartError(null);
    try {
      await handoffRegisteredSession(verified.flowId, verified.sessionId, cancelRegistration, (sessionId) => {
        if (closedRef.current) return;
        flowIdRef.current = null;
        setFlowId(null);
        onCreateKey(sessionId);
      });
    } catch {
      if (!closedRef.current) setStartError("The verified session could not be prepared for key creation. Please try again.");
    } finally {
      releasingRef.current = false;
      if (!closedRef.current) setReleasing(false);
    }
  };

  return (
    <Dialog open onClose={close} title={verified ? "Xingchi promotion: up to $1,000" : "Register Account"} description={verified ? "An optional Xingchi promotion after verified registration. Participation is not required to create an API key." : "Register a Xingchi account through the vendor's official flow."} width={verified ? 500 : 440}>
      {verified ? (
        <XingchiRegistrationPromotion pending={releasing} error={startError} onClose={close} onContinue={() => void createKey()} />
      ) : verificationRequired ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div role="status" aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <strong style={{ fontSize: "13px" }}>Verify your email with Xingchi</strong>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Complete the vendor's email verification in the browser window. This account will not be marked connected until verification succeeds.</span>
            <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>This dialog will continue checking for confirmation.</span>
          </div>
          {remoteBrowserEnabled && flowId !== null ? <XingchiRemoteBrowser flowId={flowId} active /> : null}
        </div>
      ) : awaitingVendor ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div role="status" aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <strong style={{ fontSize: "13px" }}>{status === "starting" ? "Opening browser…" : status === "validating" ? "Checking vendor session…" : "Waiting for vendor registration…"}</strong>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{status === "awaiting_login" ? (remoteBrowserEnabled ? "Finish the registration in the browser running on this server. The vendor may ask you to verify your email." : "Finish the registration in the visible browser. The vendor may ask you to verify your email.") : "The vendor session stays server-side while registration completes."}</span>
          </div>
          {remoteBrowserEnabled && flowId !== null && status === "awaiting_login" ? <XingchiRemoteBrowser flowId={flowId} active /> : null}
        </div>
      ) : failed || startError ? (
        <div role="alert" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <strong style={{ fontSize: "13px" }}>Registration did not complete</strong>
          <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{startError ?? "The registration flow ended before verification completed. Close this dialog and try again."}</span>
        </div>
      ) : (
        <form onSubmit={(event) => void submit(event)} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <Input id="xingchi-registration-email" label="Email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} disabled={submitting} />
          <Input id="xingchi-registration-password" label="Password" type="password" autoComplete="new-password" required value={password} onChange={(event) => setPassword(event.target.value)} disabled={submitting} />
          <Input id="xingchi-registration-confirm-password" label="Confirm password" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} disabled={submitting} />
          <p style={{ margin: 0, fontSize: "11px", color: "var(--text-tertiary)" }}>Registration uses the owner’s referral.</p>
          {formError ? <p role="alert" style={{ margin: 0, fontSize: "12px", color: "var(--red)" }}>{formError}</p> : null}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button variant="primary" size="sm" type="submit" disabled={submitting}>{submitting ? "Starting…" : "Register Account"}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
