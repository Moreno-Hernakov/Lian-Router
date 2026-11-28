// ZCode appeal sender: file a support ticket under the account's own plan token.
//
// The ZCode desktop client files feedback through the same host that serves
// inference, but on a different face:
//
//   POST {origin}/api/v1/feedback/ticket
//   Authorization: Bearer <planToken>
//   x-device-mid: <stable per-install id>
//   Content-Type: application/json
//   {"title":…,"content":{"description":…,"category":…,"function":…,"severity":…},
//    "contact":…,"environment":{…}}
//
// answering `{"code":0,"data":{"ticket_id":"ZCT-…"}}`. That is the only appeal
// channel ZCode exposes: the client bundle carries no `/appeal`, `/risk-control`
// or `/account/status` route, and the docs point at in-app feedback, email,
// Discord and GitHub instead.
//
// Two facts measured against the live upstream shape everything here:
//
//  - The ticket is bound to the credential that created it. Reading it back
//    with a different account's token answers `code 1001 target not found`, and
//    an anonymous token sees nothing. Filing under the account's own plan token
//    is therefore the only way the appeal is attributed to the banned account.
//  - `x-device-mid` decides whether the ticket carries a device identity at all.
//    Without it the server stores `device_mid: ""`, which is not what the
//    desktop client sends. `zcodeDeviceId` derives a stable value from the plan
//    token, so an appeal filed by the gateway looks like the same install that
//    hit the ban rather than an anonymous stranger.
//
// One POST per account, sequential: a burst of tickets against a risk system
// that already flagged the accounts is the pattern that keeps them flagged.

import { createHash } from "node:crypto";
import { ZCODE_ANTHROPIC_VERSION, zcodeCampaignAppVersion } from "./identity";
import { zcodePlanToken } from "./zcode-oauth";

const ZCODE_ORIGIN = "https://zcode.z.ai";
const TICKET_PATH = "/api/v1/feedback/ticket";

/** Fixed per-request budget; a hanging appeal must not stall a batch. */
export function zcodeAppealTimeoutMs(): number {
  return 20_000;
}

/** Gap between two ticket posts inside one batch pass. */
export const ZCODE_APPEAL_SEQUENTIAL_GAP_MS = 400;

/** Category values the endpoint accepts (read off the client's own form). */
export type ZcodeAppealCategory = "bug" | "feature" | "usage" | "performance";

/** Severity values are literal Mandarin labels, not `high`/`low`. */
export type ZcodeAppealSeverity = "P1-高" | "P2-中" | "P3-低";

/** The environment block the desktop client sends alongside a ticket. */
export interface ZcodeAppealEnvironment {
  readonly app_version: string;
  readonly platform: string;
  readonly release_channel: string;
  readonly os_category: string;
  readonly os_platform: string;
  readonly os_arch: string;
  readonly os_type: string;
  readonly os_release: string;
  readonly os_version: string;
  readonly node_version: string;
  readonly agent_provider: string;
  readonly agent_framework: string;
  readonly agent_model: string;
  readonly source: string;
}

/** OS release string, or the Node version when the runtime cannot report one. */
function systemVersion(): string {
  const reported = (process as unknown as { getSystemVersion?: () => string }).getSystemVersion;
  return typeof reported === "function" ? reported() : process.version;
}

/** Stable per-install device id, derived from the plan token. */
export function zcodeAppealDeviceId(planToken: string): string {
  const digest = createHash("sha256").update("zcode-device\0").update(planToken).digest("hex");
  const hex = `${digest.slice(0, 12)}5${digest.slice(13, 16)}8${digest.slice(17, 20)}${digest.slice(20, 32)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The environment block. Values mirror what the desktop client reports for a
 * Windows install of the current release; `platform`/`os_*` are the strings the
 * client itself sends (`win32`, not `windows`).
 */
export function zcodeAppealEnvironment(args: {
  readonly appVersion?: string;
  readonly modelId?: string;
}): ZcodeAppealEnvironment {
  const version = args.appVersion ?? zcodeCampaignAppVersion();
  return {
    app_version: version,
    platform: `${process.platform}-${process.arch}`,
    release_channel: "production",
    os_category: process.platform,
    os_platform: process.platform,
    os_arch: process.arch,
    os_type: process.platform === "win32" ? "Windows_NT" : process.platform,
    os_release: systemVersion(),
    os_version: systemVersion(),
    node_version: process.version,
    agent_provider: "ZCode Agent",
    agent_framework: "zcode-agent",
    agent_model: args.modelId ?? "GLM-5.3-Flash",
    source: "desktop-app",
  };
}

/** Outcome of one ticket POST, shaped like the buddy appeal sender's result. */
export interface ZcodeAppealOutcome {
  readonly state: "appealed" | "error";
  /** `ZCT-…` when the upstream opened a ticket. */
  readonly ticketId: string | null;
  readonly error: string | null;
}

function envelopeCode(payload: unknown): number | null {
  if (payload === null || typeof payload !== "object" || !("code" in payload)) return null;
  const code = (payload as { code: unknown }).code;
  return typeof code === "number" && Number.isFinite(code) ? Math.trunc(code) : null;
}

function ticketIdOf(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object" || !("data" in payload)) return null;
  const data = (payload as { data: unknown }).data;
  if (data === null || typeof data !== "object" || !("ticket_id" in data)) return null;
  const id = (data as { ticket_id: unknown }).ticket_id;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

function messageOf(payload: unknown): string {
  if (payload === null || typeof payload !== "object") return "";
  const message = "msg" in payload ? (payload as { msg: unknown }).msg : undefined;
  return typeof message === "string" ? message.slice(0, 300) : "";
}

/**
 * Sends one appeal under the account's own plan token. Never throws: every
 * failure path is a recorded `error`, because one dead account must not abort a
 * batch behind it.
 */
export async function sendZcodeAppeal(args: {
  readonly credential: string;
  readonly title: string;
  readonly description: string;
  readonly contact: string;
  readonly category?: ZcodeAppealCategory;
  readonly severity?: ZcodeAppealSeverity;
  readonly environment?: ZcodeAppealEnvironment;
  readonly fetcher: typeof fetch;
}): Promise<ZcodeAppealOutcome> {
  const planToken = zcodePlanToken(args.credential);
  if (planToken === "") {
    return { state: "error", ticketId: null, error: "ZCode credential carried no plan token." };
  }
  const body = {
    title: args.title,
    content: {
      description: args.description,
      category: args.category ?? "bug",
      function: "modelCallError",
      severity: args.severity ?? "P1-高",
    },
    contact: args.contact,
    environment: args.environment ?? zcodeAppealEnvironment({}),
  };
  let response: Response;
  try {
    response = await args.fetcher(`${ZCODE_ORIGIN}${TICKET_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept-language": "en-US",
        authorization: `Bearer ${planToken}`,
        "x-device-mid": zcodeAppealDeviceId(planToken),
        "x-zcode-app-version": zcodeCampaignAppVersion(),
        "http-referer": ZCODE_ORIGIN,
        "user-agent": `ZCode/${zcodeCampaignAppVersion()}`,
        "x-title": "Z Code@electron",
        "anthropic-version": ZCODE_ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(zcodeAppealTimeoutMs()),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return { state: "error", ticketId: null, error: "Appeal request timed out." };
    }
    return {
      state: "error",
      ticketId: null,
      error: error instanceof Error ? error.message : "Appeal request failed.",
    };
  }
  if (response.status === 401) {
    return { state: "error", ticketId: null, error: "Credential invalid or expired." };
  }
  const text = await response.text().catch(() => "");
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    return { state: "error", ticketId: null, error: "Appeal response returned invalid JSON." };
  }
  if (!response.ok) {
    return {
      state: "error",
      ticketId: null,
      error: `Appeal API error (${response.status})${messageOf(payload) ? `: ${messageOf(payload)}` : "."}`,
    };
  }
  const code = envelopeCode(payload);
  if (code !== null && code !== 0) {
    return {
      state: "error",
      ticketId: null,
      error: `Appeal error (code ${code})${messageOf(payload) ? `: ${messageOf(payload)}` : "."}`,
    };
  }
  const ticketId = ticketIdOf(payload);
  if (ticketId === null) {
    // A 200 without a ticket id did not demonstrably open anything.
    return { state: "error", ticketId: null, error: "Appeal response carried no ticket_id." };
  }
  return { state: "appealed", ticketId, error: null };
}
