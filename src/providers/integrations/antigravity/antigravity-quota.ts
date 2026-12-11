import type {
  FetchLike,
  ProviderQuotaResult,
  ProviderQuotaWindow,
} from "../../quota/quota-contracts";
import {
  authCredential,
  getJson,
  percentWindow,
  quotaRecord,
  record,
  text,
  number,
  isoDate,
} from "../../quota/quota-contracts";
import { getAntigravityUserAgent } from "./antigravity-protocol";

interface AntigravityQuotaFamily {
  readonly key: string;
  readonly label: string;
}

const IMPORTANT_MODELS = new Set([
  "gemini-3-flash",
  "gemini-3.1-flash-image",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash-high",
  "gemini-3.8-flash-low",
  "gemini-3.8-flash-medium",
  "gemini-3.8-flash-tiered",
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-low",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-sonar",
  "gemini-4-hydrogen-tiered-high",
  "gemini-4-hydrogen-tiered-xhigh",
  "gemini-4-hydrogen-xhigh",
  "claude-sonnet-4-6",
  "claude-opus-4-6-thinking",
  "gpt-oss-120b-medium",
]);

function modelFamily(modelId: string): AntigravityQuotaFamily {
  if (/^(?:gemini[-_]|tab_)/i.test(modelId)) return { key: "google", label: "Google" };
  if (/^(?:claude[-_]|gpt-oss[-_])/i.test(modelId)) return { key: "claude", label: "Claude" };
  return { key: `model:${modelId}`, label: modelId };
}

function isQuotaModel(modelId: string): boolean {
  return (
    IMPORTANT_MODELS.has(modelId) ||
    /^(?:gemini-\d+(?:\.\d+)?-[a-z0-9-]+|claude-[a-z0-9-]+|gpt-oss-[a-z0-9-]+)$/i.test(modelId)
  );
}

function earlierReset(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(left) <= Date.parse(right) ? left : right;
}

function mergeWindow(left: ProviderQuotaWindow, right: ProviderQuotaWindow): ProviderQuotaWindow {
  const remaining =
    left.remainingPercent === null
      ? right.remainingPercent
      : right.remainingPercent === null
        ? left.remainingPercent
        : Math.min(left.remainingPercent, right.remainingPercent);
  return {
    ...left,
    usedPercent: remaining === null ? null : 100 - remaining,
    remainingPercent: remaining,
    resetsAt: earlierReset(left.resetsAt, right.resetsAt),
  };
}

/**
 * The client's own wording for a summarised bucket. Upstream sends
 * `window: "weekly"`/`"5h"` plus a displayName that ends in "Remaining"; the
 * console row already carries the remaining percentage, so the label states
 * only which limit it is.
 */
function quotaWindowLabel(windowId: string, displayName: string | null): string {
  const window = windowId.toLowerCase();
  if (window === "weekly" || window === "week") return "Weekly limit";
  if (window === "5h" || window === "five_hour" || window === "5-hour") return "5h limit";
  if (window === "daily" || window === "day") return "Daily limit";
  const trimmed = displayName?.replace(/\s+Remaining$/i, "").trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : "Quota";
}

function parseAntigravityQuota(body: unknown): ProviderQuotaResult {
  const payload = quotaRecord(body);
  const groups = Array.isArray(payload.groups) ? payload.groups : [];
  if (groups.length > 0) {
    const windows: ProviderQuotaWindow[] = [];
    for (const rawGroup of groups) {
      const group = record(rawGroup);
      if (!group) continue;
      const groupLabel = text(group.displayName) ?? "Quota";
      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      for (const rawBucket of buckets) {
        const bucket = record(rawBucket);
        if (!bucket) continue;
        const remaining = number(bucket.remainingFraction);
        const reset = isoDate(bucket.resetTime);
        if (remaining === null && reset === null) continue;
        const windowId = text(bucket.window) ?? text(bucket.bucketId) ?? "quota";
        windows.push(
          percentWindow(
            text(bucket.bucketId) ?? `${groupLabel}:${windowId}`,
            `${groupLabel} · ${quotaWindowLabel(windowId, text(bucket.displayName))}`,
            remaining === null ? null : (1 - Math.min(1, Math.max(0, remaining))) * 100,
            reset,
          ),
        );
      }
    }
    if (windows.length > 0) {
      return {
        source: "antigravity",
        plan: text(payload.tier) ?? text(payload.plan) ?? "Antigravity",
        windows,
        error: null,
      };
    }
  }
  const models =
    record(payload.models) ?? record(payload.modelQuotas) ?? record(payload.quota) ?? {};
  const grouped = new Map<string, ProviderQuotaWindow>();
  for (const [modelId, raw] of Object.entries(models)) {
    const model = record(raw);
    if (!model || model.isInternal === true || !isQuotaModel(modelId)) continue;
    const family = modelFamily(modelId);
    const infos = [
      ["quota", model.quotaInfo],
      ["daily", model.dailyQuotaInfo],
      ["weekly", model.weeklyQuotaInfo],
      ["quotas", model.quotaInfos],
      ["daily-quotas", model.dailyQuotaInfos],
      ["weekly-quotas", model.weeklyQuotaInfos],
    ] as const;
    for (const [slot, value] of infos) {
      const entries = Array.isArray(value) ? value : [value];
      for (const infoRaw of entries) {
        const info = record(infoRaw);
        if (!info) continue;
        const remaining = number(info.remainingFraction);
        const reset = isoDate(info.resetTime);
        if (remaining === null && reset === null) continue;
        const windowLabel = text(info.windowLabel) ?? text(info.windowId) ?? "Quota";
        const window = percentWindow(
          `${family.key}:${slot}`,
          `${family.label} · ${windowLabel}`,
          remaining === null ? null : (1 - Math.min(1, Math.max(0, remaining))) * 100,
          reset,
        );
        const key = `${family.key}:${slot}:${windowLabel}`;
        const previous = grouped.get(key);
        grouped.set(key, previous === undefined ? window : mergeWindow(previous, window));
      }
    }
  }
  return {
    source: "antigravity",
    plan: text(payload.tier) ?? text(payload.plan) ?? "Antigravity",
    windows: [...grouped.values()],
    error: null,
  };
}

export async function fetchAntigravityQuota(
  credential: string,
  fetcher: FetchLike,
): Promise<ProviderQuotaResult> {
  const fields = authCredential(credential);
  const access = text(fields.accessToken) ?? credential;
  const headers = {
    authorization: `Bearer ${access}`,
    // Discovered client UA, never a stale pinned version or invented
    // x-client-* headers the reference client does not send.
    "user-agent": getAntigravityUserAgent(),
  };
  // Primary: quota summary on the production host, then sandbox (reference
  // order); the models endpoint below is only the legacy fallback. An
  // unrecognized (empty) primary shape falls through rather than reporting
  // a phantom empty quota.
  for (const host of [
    "https://daily-cloudcode-pa.googleapis.com",
    "https://daily-cloudcode-pa.sandbox.googleapis.com",
  ]) {
    try {
      const result = parseAntigravityQuota(
        await getJson(
          `${host}/v1internal:retrieveUserQuotaSummary`,
          headers,
          fetcher,
          { project: fields.projectId ?? fields.providerAccountId },
        ),
      );
      if (result.windows.length > 0) return result;
    } catch {
      // Fall through to the next host, then the legacy endpoint.
    }
  }
  return parseAntigravityQuota(
    await getJson(
      "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      headers,
      fetcher,
      { project: fields.projectId ?? fields.providerAccountId },
    ),
  );
}
