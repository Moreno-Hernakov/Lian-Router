import type { XingchiKeyCreationFlow } from "../../../../src/console/quota/xingchi-key-creation-contracts";

export interface VerifiedRegistration {
  readonly flowId: string;
  readonly sessionId: string;
  readonly email: string;
}

/** Only this registration dialog's verified response may enter the promotion phase. */
export function verifiedRegistration(flowId: string | null, flow: XingchiKeyCreationFlow | undefined, failed: boolean): VerifiedRegistration | null {
  if (failed || flowId === null || flow?.flowId !== flowId || !isConnectedRegistrationReady(flow.status, flow.vendorSession?.status)) return null;
  const session = flow.vendorSession;
  return session?.id ? { flowId, sessionId: session.id, email: session.email } : null;
}

export function registrationError(email: string, password: string, confirmPassword: string): string | null {
  if (!email.trim() || !password || !confirmPassword) return "Enter your email, password, and password confirmation.";
  if (password !== confirmPassword) return "The password confirmation does not match.";
  return null;
}

export function isConnectedRegistrationReady(flowStatus: string | undefined, sessionStatus: string | undefined): boolean {
  return flowStatus === "ready" && sessionStatus === "connected";
}

/** Close, unmount, and Continue share one request; a failed cancellation can be retried. */
export function createRegistrationCancellation(cancel: (id: string) => Promise<void>) {
  let pending: { id: string; promise: Promise<void> } | null = null;
  return (id: string) => {
    if (pending?.id === id) return pending.promise;
    const promise = cancel(id).catch((error: unknown) => {
      pending = null;
      throw error;
    });
    pending = { id, promise };
    return promise;
  };
}

/** Handoff only after the ephemeral registration flow has been cancelled durably. */
export async function handoffRegisteredSession(
  flowId: string,
  sessionId: string,
  cancelFlow: (flowId: string) => Promise<void>,
  createKey: (sessionId: string) => void,
): Promise<void> {
  await cancelFlow(flowId);
  createKey(sessionId);
}
