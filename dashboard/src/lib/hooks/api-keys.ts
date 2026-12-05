import { consoleRequest } from "../api";
import type { ApiErrorShape } from "../api";
import type {
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  RevealApiKeyResponse,
  ShareKeyResponse,
  SharedKeySummary,
  OwnerSharedKeyActivityDetail,
  UpdateApiKeyResponse,
  ApiKeyAccountOptionsResponse,
  AccountMetadataRefreshResult,
} from "../contracts";
import { queryKeys } from "../query-keys";
import { QUERY_OPTIONS, assertApiKeys, querySignal } from "./common";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";


/** Creates an API key and refreshes the key list; the returned secret is one-time data. */
export function useCreateApiKey() {
  const queryClient = useQueryClient();
  return useMutation<CreateApiKeyResponse, ApiErrorShape, CreateApiKeyRequest>({
    mutationFn: (request) =>
      consoleRequest<CreateApiKeyResponse>("/api-keys", {
        method: "POST",
        body: JSON.stringify(request),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

/** Updates API-key limits or labels through the existing partial-update contract. */
export function useUpdateApiKey() {
  const queryClient = useQueryClient();
  return useMutation<
    UpdateApiKeyResponse,
    ApiErrorShape,
    { keyId: string; request: Partial<CreateApiKeyRequest> }
  >({
    mutationFn: ({ keyId, request }) =>
      consoleRequest<UpdateApiKeyResponse>(`/api-keys/${encodeURIComponent(keyId)}`, {
        method: "PATCH",
        body: JSON.stringify(request),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

/**
 * Rotates one personal key's secret in place and refreshes the key list.
 *
 * The response carries the new plaintext exactly once; the row keeps its id,
 * label, limits, and policy, so only the credential material changes.
 */
export function useRotateApiKey() {
  const queryClient = useQueryClient();
  return useMutation<UpdateApiKeyResponse, ApiErrorShape, string>({
    mutationFn: (keyId) =>
      consoleRequest<UpdateApiKeyResponse>(
        `/api-keys/${encodeURIComponent(keyId)}/rotate`,
        { method: "POST" },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

/** Revokes an API key and refreshes the key list. */
export function useRevokeApiKey() {
  const queryClient = useQueryClient();
  return useMutation<{ success: boolean }, ApiErrorShape, string>({
    mutationFn: (keyId) =>
      consoleRequest<{ success: boolean }>(`/api-keys/${encodeURIComponent(keyId)}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

/**
 * Reads back one personal key's stored secret.
 *
 * A mutation rather than a query: reading a credential is a deliberate,
 * audited act, and it must not be replayed from a cache or refetched by a
 * background invalidation. The caller stores the result in local state and
 * drops it when the panel closes.
 */
export function useRevealApiKey() {
  return useMutation<RevealApiKeyResponse, ApiErrorShape, string>({
    mutationFn: (keyId) =>
      consoleRequest<RevealApiKeyResponse>(`/api-keys/${encodeURIComponent(keyId)}/secret`, {
        method: "GET",
      }),
  });
}

/** Mints a public enrollment link; the bearer token is returned once. */
export function useShareApiKey() {
  return useMutation<
    ShareKeyResponse,
    ApiErrorShape,
    { keyId: string; expiresAt?: string | null }
  >({
    mutationFn: ({ keyId, ...body }) =>
      consoleRequest<ShareKeyResponse>(`/api-keys/${encodeURIComponent(keyId)}/share`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
  });
}


/** Loads tenant API-key metadata; secrets are never returned by this query. */
export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.apiKeys.all,
    queryFn: (context) =>
      consoleRequest<unknown>("/api-keys", { signal: querySignal(context) }).then(assertApiKeys),
    ...QUERY_OPTIONS,
  });
}

/** Reads persisted safe metadata only; opening a form never contacts an upstream. */
export function useApiKeyAccountOptions(keyId?: string, enabled = true, providerIds: readonly string[] = []) {
  const queryKey = queryKeys.apiKeys.accountOptions(keyId, providerIds);
  const params = new URLSearchParams();
  if (keyId) params.set("keyId", keyId);
  for (const providerId of queryKey[4]) params.append("providerIds", providerId);
  const query = params.toString();
  return useQuery({
    queryKey,
    queryFn: (context) => consoleRequest<ApiKeyAccountOptionsResponse>(
      `/api-keys/account-options${query ? `?${query}` : ""}`,
      { signal: querySignal(context) },
    ),
    ...QUERY_OPTIONS,
    enabled,
  });
}

/** Explicit owner action: reconcile one saved session, then refresh the safe roster. */
export function useRefreshApiKeyAccountOptions() {
  const client = useQueryClient();
  return useMutation<AccountMetadataRefreshResult, ApiErrorShape, string>({
    mutationFn: (vendorSessionId) => consoleRequest<AccountMetadataRefreshResult>("/api-keys/account-options/refresh", {
      method: "POST", body: JSON.stringify({ vendorSessionId }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.apiKeys.accountOptionsAll });
    },
  });
}

/** Lists child credentials and safe usage aggregates for one share template. */
export function useSharedKeys(parentKeyId: string | null) {
  return useQuery({
    queryKey: queryKeys.apiKeys.sharedKeys(parentKeyId ?? ""),
    queryFn: (context) =>
      consoleRequest<SharedKeySummary[]>(
        `/api-keys/${encodeURIComponent(parentKeyId ?? "")}/shared-keys`,
        { signal: querySignal(context) },
      ),
    enabled: parentKeyId !== null,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  });
}

/** Loads a child's top model aggregates and recent safe request metadata. */
export function useSharedKeyActivity(parentKeyId: string | null, childKeyId: string | null) {
  return useQuery({
    queryKey: queryKeys.apiKeys.sharedKeyActivity(parentKeyId ?? "", childKeyId ?? ""),
    queryFn: (context) =>
      consoleRequest<OwnerSharedKeyActivityDetail>(
        `/api-keys/${encodeURIComponent(parentKeyId ?? "")}/shared-keys/${encodeURIComponent(childKeyId ?? "")}/activity`,
        { signal: querySignal(context) },
      ),
    enabled: parentKeyId !== null && childKeyId !== null,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  });
}

/** Revokes a child credential, invalidating its parent's live summary. */
export function useRevokeSharedKey() {
  const queryClient = useQueryClient();
  return useMutation<{ success: boolean }, ApiErrorShape, { parentKeyId: string; childKeyId: string }>({
    mutationFn: ({ childKeyId }) =>
      consoleRequest<{ success: boolean }>(`/api-keys/${encodeURIComponent(childKeyId)}`, { method: "DELETE" }),
    onSuccess: async (_result, { parentKeyId }) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.sharedKeys(parentKeyId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

