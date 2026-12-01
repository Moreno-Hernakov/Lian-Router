/**
 * Infers the vendor "group" a key belongs to.
 *
 * The vendor exposes **no** group field: `/api/v1/user/*` rejects an `sk-` key,
 * no endpoint reports a key's group, and `/v1/models` is the only per-key
 * answer an operator can read. The group is therefore inferred from the model
 * ids a key answered for, and the result is labelled as inferred ("Anthropic
 * models") rather than presented as vendor metadata that does not exist.
 *
 * Inference rules, deliberately simple:
 * - every id `claude*`           → anthropic
 * - every id `gpt*` / `o<digit>*` → openai
 * - every id `gemini*`           → google
 * - no ids at all                → unknown ("not synced yet")
 * - more than one family         → mixed
 */
import type {
  ModelGroup,
  ModelGroupAccount,
  ModelGroupName,
  ModelGroupsResponse,
} from "./contracts";
import { accountCatalogModelIds } from "../../../providers/discovery/account-catalog";

const GROUP_LABELS: Readonly<Record<ModelGroupName, string>> = {
  anthropic: "Anthropic models",
  openai: "OpenAI models",
  google: "Google models",
  mixed: "Mixed models",
  unknown: "Not synced",
};

/** Canonical display order; a UI that reorders them reads worse. */
const GROUP_ORDER: readonly ModelGroupName[] = [
  "anthropic",
  "openai",
  "google",
  "mixed",
  "unknown",
];

type ModelFamily = "anthropic" | "openai" | "google" | "other";

function familyOf(modelId: string): ModelFamily {
  const id = modelId.trim().toLowerCase();
  if (id.startsWith("claude")) return "anthropic";
  if (id.startsWith("gpt") || /^o\d/.test(id)) return "openai";
  if (id.startsWith("gemini")) return "google";
  return "other";
}

/** The inferred group for one account's model set. */
export function inferModelGroup(modelIds: readonly string[]): ModelGroupName {
  if (modelIds.length === 0) return "unknown";
  const families = new Set(modelIds.map(familyOf));
  if (families.size === 1) {
    const only = [...families][0];
    return only === "anthropic" || only === "openai" || only === "google" ? only : "unknown";
  }
  // A claude-free set that mixes gpt- and gemini-shaped ids is still a group
  // the operator wants to see; "mixed" names exactly that without inventing a
  // vendor group id.
  return "mixed";
}

export interface GroupableAccount {
  readonly id: string;
  readonly label: string;
  readonly email: string | null;
  readonly modelIds: readonly string[];
}

/**
 * Buckets accounts by inferred group and unions their catalogs.
 *
 * Accounts with an empty catalog land in `unknown`, which keeps a key visible
 * (and its "Sync models" action reachable) before it has ever been read.
 */
export function buildModelGroups(accounts: readonly GroupableAccount[]): ModelGroup[] {
  const byGroup = new Map<ModelGroupName, GroupableAccount[]>();
  for (const account of accounts) {
    const group = inferModelGroup(account.modelIds);
    const list = byGroup.get(group) ?? [];
    list.push(account);
    byGroup.set(group, list);
  }
  const groups: ModelGroup[] = [];
  for (const group of GROUP_ORDER) {
    const members = byGroup.get(group);
    if (members === undefined || members.length === 0) continue;
    const modelIds = [...new Set(members.flatMap((member) => member.modelIds))].sort((a, b) =>
      a.localeCompare(b),
    );
    const rows: ModelGroupAccount[] = members.map((member) => ({
      id: member.id,
      label: member.label,
      email: member.email,
      modelIds: [...member.modelIds].sort((a, b) => a.localeCompare(b)),
    }));
    groups.push({
      group,
      label: GROUP_LABELS[group],
      modelIds,
      accounts: rows,
      keyCount: rows.length,
    });
  }
  return groups;
}

/** Store-level projection helper: raw rows → response. */
export function modelGroupsFromAccountRows(
  providerId: string,
  rows: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly accountEmail: string | null;
    readonly modelCatalog: unknown;
  }>,
): ModelGroupsResponse {
  return {
    providerId,
    groups: buildModelGroups(
      rows.map((row) => ({
        id: row.id,
        label: row.label,
        email: row.accountEmail,
        modelIds: accountCatalogModelIds(row.modelCatalog),
      })),
    ),
  };
}
