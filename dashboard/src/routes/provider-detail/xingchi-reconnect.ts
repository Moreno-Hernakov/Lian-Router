import type { XingchiKeyCreationFlow, XingchiKeyCreationStart } from "../../../../src/console/quota/xingchi-key-creation-contracts";

export interface XingchiReconnectLifecycle {
  readonly begin: () => Promise<XingchiKeyCreationStart>;
  readonly close: () => Promise<void>;
  readonly isClosed: () => boolean;
  readonly finish: () => void;
  readonly attach: () => () => void;
}

/** One dialog owns one start and at most one cancellation, including delayed starts. */
export function createXingchiReconnectLifecycle(
  start: () => Promise<XingchiKeyCreationStart>,
  cancel: (flowId: string) => Promise<void>,
): XingchiReconnectLifecycle {
  let attached = false;
  let closed = false;
  let terminal = false;
  let starting: Promise<XingchiKeyCreationStart> | undefined;
  let cancellation: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const cancelOnce = (flowId: string) => {
    cancellation ??= cancel(flowId);
    return cancellation;
  };
  const begin = () => {
    starting ??= start();
    return starting;
  };
  const close = () => {
    closed = true;
    closing ??= (async () => {
      if (!starting) return;
      const flow = await starting.catch(() => undefined);
      if (flow && !terminal) await cancelOnce(flow.flowId);
    })();
    return closing;
  };
  return {
    begin,
    close,
    isClosed: () => closed,
    finish: () => { terminal = true; },
    attach: () => {
      attached = true;
      return () => {
        attached = false;
        // React StrictMode immediately reattaches; only a real unmount cancels.
        queueMicrotask(() => { if (!attached) void close().catch(() => undefined); });
      };
    },
  };
}

export function xingchiReconnectIdentity(flow: XingchiKeyCreationFlow | undefined, sessionId: string): "pending" | "verified" | "invalid" {
  if (flow?.status !== "complete") return "pending";
  return flow.vendorSession?.id === sessionId && flow.vendorSession.status === "connected" ? "verified" : "invalid";
}

/** The same synchronous lock spans import, confirmation, and reconnect dialogs. */
export function createXingchiSessionGuard() {
  let active = false;
  return {
    acquire: () => {
      if (active) return false;
      active = true;
      return true;
    },
    release: () => { active = false; },
  };
}
