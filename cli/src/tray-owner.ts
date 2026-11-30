import { resolveControlConnection, isProcessAlive } from "../tray/connection";
import { isTrayRunning } from "./tray-launcher";

/** A handoff is complete only when the spawned owner serves the whole stack. */
export async function waitForTrayOwner(
  installRoot: string,
  ownerPid: number,
  gatewayPort: number,
  timeoutMs = 60_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(ownerPid)) return false;
    const resolved = resolveControlConnection(installRoot);
    if (resolved.ok && resolved.connection.handshake.pid === ownerPid) {
      const status = await resolved.connection.client.status();
      if (status.ok && status.data.state === "running" && status.data.port === gatewayPort) {
        try {
          const response = await fetch(`http://127.0.0.1:${gatewayPort}/health/ready`, {
            signal: AbortSignal.timeout(1_000),
          });
          const body: unknown = await response.json();
          if (
            response.ok && typeof body === "object" && body !== null &&
            "status" in body && body.status === "ready" &&
            await isTrayRunning(installRoot)
          ) return true;
        } catch {
          // The successor has a control port before its database-backed readiness settles.
        }
      }
    }
    await Bun.sleep(100);
  }
  return false;
}
