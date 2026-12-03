/**
 * Trusted, sanitized mapping of backend error codes to operator-facing copy
 * for vendor-session operations (import / reconnect / delete).
 *
 * Rules the renderers must keep:
 * - never echo `error.message` from an upstream/vendor body — only these
 *   tables and the fallback below;
 * - `needs_login` and the auth-flavored codes point at Reconnect; schema and
 *   network flavors do not;
 * - the old generic "may need to sign in again" line was wrong for every
 *   non-auth failure and is gone.
 */
import type { ApiErrorShape } from "../../lib/api";

export interface XingchiSessionErrorView {
  readonly text: string;
  readonly suggestReconnect: boolean;
  readonly retryable: boolean;
}

const IMPORT_ERRORS: Readonly<Record<string, Omit<XingchiSessionErrorView, "retryable"> & { retryable?: boolean }>> = {
  invalid_key_selection: { text: "The vendor key list changed. Refresh the preview and select the keys again.", suggestReconnect: false, retryable: true },
  session_busy: { text: "This saved session has another operation running. Wait for it to finish, then retry.", suggestReconnect: false, retryable: true },
  needs_login: {
    text: "The saved session needs sign-in. Reconnect with the saved account, then import.",
    suggestReconnect: true,
  },
  vendor_auth: {
    text: "The vendor rejected this session. Reconnect with the saved account, then import again.",
    suggestReconnect: true,
  },
  vendor_network: {
    text: "The vendor could not be reached. Retry the import when the connection recovers.",
    suggestReconnect: false,
    retryable: true,
  },
  vendor_list_schema: {
    text: "The vendor key-list format is not supported. Reconnecting will not repair this response; use manual Add Account or check for an update.",
    suggestReconnect: false,
  },
  vendor_session_not_found: {
    text: "This saved session no longer exists locally. Refresh the page.",
    suggestReconnect: false,
  },
  vendor_key_list_failed: {
    text: "The vendor key list could not be read (network or response format). Retrying may help.",
    suggestReconnect: false,
    retryable: true,
  },
  provider_unavailable: {
    text: "Xingchi provider routing is unavailable right now.",
    suggestReconnect: false,
  },
  import_busy: {
    text: "Another import is already running. Wait for it to finish.",
    suggestReconnect: false,
    retryable: true,
  },
  invalid_request: {
    text: "The import request was rejected as malformed.",
    suggestReconnect: false,
  },
};

const RECONNECT_ERRORS: Readonly<Record<string, Omit<XingchiSessionErrorView, "retryable"> & { retryable?: boolean }>> = {
  session_busy: { text: "This saved session has another operation running. Wait before reconnecting.", suggestReconnect: false, retryable: true },
  identity_mismatch: {
    text: "The browser sign-in resolved to a different account. Nothing was changed — sign in with the same address this session was saved for.",
    suggestReconnect: true,
  },
  browser_unavailable: {
    text: "No local Chrome or Edge is available for the reconnect window.",
    suggestReconnect: false,
  },
  vendor_session_not_found: {
    text: "This saved session no longer exists locally.",
    suggestReconnect: false,
  },
  login_timeout: {
    text: "The sign-in window timed out. Start reconnect again and finish in the browser.",
    suggestReconnect: true,
    retryable: true,
  },
  browser_closed: {
    text: "The browser window was closed before sign-in completed.",
    suggestReconnect: true,
    retryable: true,
  },
  cancelled: { text: "Sign-in was cancelled. Start Reconnect again when ready.", suggestReconnect: true },
  expired: { text: "The sign-in flow expired. Start Reconnect again.", suggestReconnect: true },
  needs_login: { text: "The session was not authenticated. Start Reconnect again.", suggestReconnect: true },
  vendor_auth: { text: "The vendor rejected this sign-in. Start Reconnect again with the saved account.", suggestReconnect: true },
  vendor_network: { text: "The vendor could not be reached. Retry when the connection recovers.", suggestReconnect: false, retryable: true },
};

const DELETE_ERRORS: Readonly<Record<string, Omit<XingchiSessionErrorView, "retryable"> & { retryable?: boolean }>> = {
  session_busy: { text: "This saved session is reconnecting or importing. Wait for it to finish before deleting.", suggestReconnect: false, retryable: true },
  vendor_session_not_found: {
    text: "This saved session no longer exists locally. Refresh the page.",
    suggestReconnect: false,
  },
};

const FALLBACK: XingchiSessionErrorView = {
  text: "The operation failed. Check the console log for details.",
  suggestReconnect: false,
  retryable: false,
};

/** Map one operation's error to sanitized operator-facing view state. */
export function xingchiSessionError(
  operation: "import" | "reconnect" | "delete",
  error: ApiErrorShape | undefined,
): XingchiSessionErrorView {
  if (error?.origin === "network") {
    return {
      text: "The gateway could not be reached. Check the connection and retry.",
      suggestReconnect: false,
      retryable: true,
    };
  }
  const table = operation === "import" ? IMPORT_ERRORS : operation === "reconnect" ? RECONNECT_ERRORS : DELETE_ERRORS;
  const known = error?.code !== undefined ? table[error.code] : undefined;
  if (known === undefined) return FALLBACK;
  return { text: known.text, suggestReconnect: known.suggestReconnect, retryable: known.retryable === true };
}
