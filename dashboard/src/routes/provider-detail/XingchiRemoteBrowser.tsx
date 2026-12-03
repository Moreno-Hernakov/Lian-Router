import type { ReactNode } from "react";

/**
 * Server-side remote browser viewer — not available in the local build.
 *
 * The local gateway opens a real Chrome window on this machine, so the flow
 * dialogs render instructions and poll the flow status instead of streaming a
 * remote viewport. The VPS build swaps in a frame viewer; the import sites stay
 * identical, so `XingchiKeyCreationDialog`, `XingchiReconnectDialog`, and
 * `XingchiRegistrationDialog` remain the same components on both builds.
 */
export function XingchiRemoteBrowser({ active }: { readonly flowId: string; readonly active: boolean }): ReactNode {
  if (!active) return null;
  return (
    <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)" }}>
      A Chrome window opened on this machine. Finish signing in there; this dialog follows along.
    </p>
  );
}
