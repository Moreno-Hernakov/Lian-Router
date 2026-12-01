import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { consoleRequest, type ApiErrorShape } from "../api";
import { queryKeys } from "../query-keys";
import { QUERY_OPTIONS, querySignal } from "./common";

/** One address (or CIDR range) refused shared access. */
export interface BlockedIp {
  readonly id: string;
  readonly ip: string;
  readonly ipKey: string;
  readonly label: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly releaseAt: string | null;
}

/** Active blocks for the signed-in tenant. */
export function useBlockedIps() {
  return useQuery<readonly BlockedIp[]>({
    queryKey: queryKeys.shareBlocks.all,
    queryFn: async (context) => {
      const result = await consoleRequest<{ blocks: readonly BlockedIp[] }>("/share-blocks", {
        signal: querySignal(context),
      });
      return result.blocks;
    },
    ...QUERY_OPTIONS,
  });
}

/** Creates a block; the server also revokes the address's live child keys. */
export function useBlockIp() {
  const queryClient = useQueryClient();
  return useMutation<
    { block: BlockedIp; revoked: readonly string[] },
    ApiErrorShape,
    { ip: string; reason?: string; releaseAt?: string | null }
  >({
    mutationFn: (input) =>
      consoleRequest<{ block: BlockedIp; revoked: readonly string[] }>("/share-blocks", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.shareBlocks.all });
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all });
    },
  });
}

/** Releases a block so the address can enroll again. */
export function useUnblockIp() {
  const queryClient = useQueryClient();
  return useMutation<{ success: boolean }, ApiErrorShape, string>({
    mutationFn: (id) =>
      consoleRequest<{ success: boolean }>("/share-blocks", {
        method: "DELETE",
        body: JSON.stringify({ id }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.shareBlocks.all });
    },
  });
}
