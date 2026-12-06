import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { consoleRequest } from "../api";
import type { ApiErrorShape } from "../api";
import type {
  XingchiKeyCreateRequest,
  XingchiKeyCreateResponse,
  XingchiKeyCreationCapability,
  XingchiKeyCreationFlow,
  XingchiKeyCreationOptions as XingchiKeyOptions,
  XingchiKeyCreationStart,
  XingchiKeyCreationStartRequest,
  XingchiKeyCreationStatus,
  XingchiVendorKeyCandidate,
  XingchiVendorKeyListResponse,
  XingchiKeyImportRequest,
  XingchiKeyImportResponse,
  XingchiKeyImportResult,
  XingchiRegistrationRequest,
} from "../../../../src/console/quota/xingchi-key-creation-contracts";
import { queryKeys } from "../query-keys";
import { querySignal } from "./common";

/**
 * Tenant-bound Xingchi key-creation flow.
 *
 * The gateway opens a visible Chrome window, the operator signs in there, and
 * the server captures the vendor token in memory. The dashboard only ever sees
 * this opaque flow id and, at the end, the saved provider account — never the
 * vendor session or the key value.
 */
const FLOW_BASE = "/quota/xingchi-key-creation-flows";
const POLL_INTERVAL_MS = 1_500;

/** Statuses that can still change without another operator action. */
const ACTIVE_STATUSES: Readonly<Partial<Record<XingchiKeyCreationStatus, true>>> = {
  starting: true,
  awaiting_login: true,
  validating: true,
  verification_required: true,
  creating: true,
};

export function xingchiKeyCreationPollInterval(status: XingchiKeyCreationStatus | undefined): number | false {
  return status !== undefined && ACTIVE_STATUSES[status] === true ? POLL_INTERVAL_MS : false;
}

function flowPath(flowId: string): string {
  return `${FLOW_BASE}/${encodeURIComponent(flowId)}`;
}

/**
 * Whether this installation can open a visible browser for the flow at all.
 * The action is not rendered when either half is false: a remote console has
 * no local Chrome to drive, and the gateway rejects a non-loopback trigger.
 */
export function useXingchiKeyCreationCapability(enabled: boolean) {
  return useQuery<XingchiKeyCreationCapability, ApiErrorShape>({
    queryKey: queryKeys.quota.xingchiKeyCreationCapabilities(),
    queryFn: (context) =>
      consoleRequest<XingchiKeyCreationCapability>(`${FLOW_BASE}/capabilities`, {
        signal: querySignal(context),
      }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** Starts login or a selected tenant-owned saved-session flow. */
export function useStartXingchiKeyCreation() {
  const queryClient = useQueryClient();
  return useMutation<XingchiKeyCreationStart, ApiErrorShape, Omit<XingchiKeyCreationStartRequest, "registration">>({
    gcTime: 0,
    retry: false,
    mutationFn: (request) =>
      consoleRequest<XingchiKeyCreationStart>(FLOW_BASE, {
        method: "POST",
        body: JSON.stringify(request),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.quota.xingchiVendorSessions() });
    },
  });
}

/** Registration credentials bypass React Query's mutation cache entirely. */
export async function registerXingchiAccount(registration: XingchiRegistrationRequest) {
  return consoleRequest<XingchiKeyCreationStart>(FLOW_BASE, {
    method: "POST",
    body: JSON.stringify({ mode: "register", registration }),
  });
}

/**
 * Reads one flow. The gateway binds it to the initiating tenant and user, so a
 * foreign id answers 404 and the dialog treats that as an ended flow.
 */
export function useXingchiKeyCreationFlow(flowId: string | null) {
  return useQuery<XingchiKeyCreationFlow, ApiErrorShape>({
    queryKey: queryKeys.quota.xingchiKeyCreationFlow(flowId ?? ""),
    queryFn: (context) =>
      consoleRequest<XingchiKeyCreationFlow>(flowPath(flowId ?? ""), {
        signal: querySignal(context),
      }),
    enabled: flowId !== null,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => xingchiKeyCreationPollInterval(query.state.data?.status),
  });
}

/** Cancels a live flow; idempotent on the gateway. */
export async function cancelXingchiKeyCreationFlow(flowId: string): Promise<void> {
  await consoleRequest<{ flowId: string; status: "cancelled" }>(flowPath(flowId), {
    method: "DELETE",
  });
}

/** Loads the categories/groups the signed-in vendor session can actually use. */
export function useXingchiKeyOptions(flowId: string | null, enabled: boolean) {
  return useQuery<XingchiKeyOptions, ApiErrorShape>({
    queryKey: queryKeys.quota.xingchiKeyCreationOptions(flowId ?? ""),
    queryFn: (context) =>
      consoleRequest<XingchiKeyOptions>(`${flowPath(flowId ?? "")}/options`, {
        signal: querySignal(context),
      }),
    enabled: enabled && flowId !== null,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Creates the vendor key through the flow's captured session and stores the
 * returned secret as an encrypted provider account. No key value crosses this
 * boundary.
 */
export function useCreateXingchiKey(flowId: string) {
  const queryClient = useQueryClient();
  return useMutation<XingchiKeyCreateResponse, ApiErrorShape, XingchiKeyCreateRequest>({
    // A request may carry an operator-supplied custom key. Mutation variables
    // are held in the query cache until GC, so drop them immediately after the
    // request settles instead of retaining the secret for the default window.
    gcTime: 0,
    retry: false,
    mutationFn: (request) =>
      consoleRequest<XingchiKeyCreateResponse>(`${flowPath(flowId)}/keys`, {
        method: "POST",
        body: JSON.stringify(request),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.providers.accounts("xingchi") }),
        queryClient.invalidateQueries({ queryKey: queryKeys.providers.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quota.all }),
      ]);
      queryClient.removeQueries({
        queryKey: queryKeys.quota.xingchiKeyCreationFlow(flowId),
      });
    },
  });
}

/**
 * Imports the vendor account's existing keys through one saved dashboard
 * session. The backend reads the vendor key list and stores each usable
 * secret as an encrypted provider account; the response carries only names
 * and statuses, never key values.
 */
export type { XingchiKeyImportResponse, XingchiKeyImportResult };


export type { XingchiVendorKeyCandidate, XingchiVendorKeyListResponse, XingchiKeyImportRequest };

/** Loads safe vendor-key metadata for one explicitly opened selection dialog. */
export function useXingchiVendorKeys(sessionId: string | null) {
  return useQuery<XingchiVendorKeyListResponse, ApiErrorShape>({
    queryKey: queryKeys.quota.xingchiVendorKeys(sessionId ?? ""),
    queryFn: (context) => consoleRequest<XingchiVendorKeyListResponse>(
      `/quota/xingchi-vendor-sessions/${encodeURIComponent(sessionId ?? "")}/keys`,
      { signal: querySignal(context) },
    ),
    enabled: sessionId !== null,
    staleTime: 0,
    retry: false,
    refetchOnMount: "always",
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useImportXingchiVendorKeys() {
  const queryClient = useQueryClient();
  return useMutation<XingchiKeyImportResponse, ApiErrorShape, { sessionId: string; keyIds: XingchiKeyImportRequest["keyIds"] }>({
    gcTime: 0,
    retry: false,
    mutationFn: ({ sessionId, keyIds }) => {
      if (keyIds.length === 0 || keyIds.length > 2000 || new Set(keyIds).size !== keyIds.length) {
        return Promise.reject({ status: 400, code: "invalid_request", message: "Select one or more available keys." } satisfies ApiErrorShape);
      }
      return consoleRequest<XingchiKeyImportResponse>(
        `/quota/xingchi-vendor-sessions/${encodeURIComponent(sessionId)}/import-keys`,
        { method: "POST", body: JSON.stringify({ keyIds } satisfies XingchiKeyImportRequest) },
      );
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.providers.accounts("xingchi") }),
        queryClient.invalidateQueries({ queryKey: queryKeys.providers.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.quota.all }),
      ]);
    },
  });
}

/** Await the same canonical caches before closing a completed reconnect. */
export async function refreshXingchiSessionCaches(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.quota.xingchiVendorSessions() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.providers.accounts("xingchi") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.providers.all }),
    // Import and creation now seed the catalog server-side, so the model list
    // is stale the moment either returns.
    queryClient.invalidateQueries({ queryKey: queryKeys.providers.models("xingchi") }),
    queryClient.invalidateQueries({ queryKey: queryKeys.quota.all }),
  ]);
}

export interface XingchiSessionDeleteResponse {
  readonly sessionId: string;
  readonly status: "deleted";
}

/**
 * Deletes one local saved vendor session row. The vendor account, its API
 * keys, and locally imported provider credentials are untouched — only the
 * dashboard's stored session (and with it balance/check-in reads) disappears.
 */
export function useDeleteXingchiVendorSession() {
  const queryClient = useQueryClient();
  return useMutation<XingchiSessionDeleteResponse, ApiErrorShape, { sessionId: string }>({
    gcTime: 0,
    retry: false,
    mutationFn: ({ sessionId }) =>
      consoleRequest<XingchiSessionDeleteResponse>(
        `/quota/xingchi-vendor-sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE" },
      ),
    onSuccess: () => refreshXingchiSessionCaches(queryClient),
  });
}

/**
 * Starts a reconnect flow: a visible browser sign-in bound to one saved
 * session. The backend accepts only the same verified email; a different
 * account fails with `identity_mismatch` and nothing is written.
 */
export function useReconnectXingchiVendorSession() {
  const queryClient = useQueryClient();
  return useMutation<XingchiKeyCreationStart, ApiErrorShape, { sessionId: string }>({
    gcTime: 0,
    retry: false,
    mutationFn: ({ sessionId }) =>
      consoleRequest<XingchiKeyCreationStart>(FLOW_BASE, {
        method: "POST",
        body: JSON.stringify({ mode: "reconnect", vendorSessionId: sessionId }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.quota.xingchiVendorSessions() });
    },
  });
}

