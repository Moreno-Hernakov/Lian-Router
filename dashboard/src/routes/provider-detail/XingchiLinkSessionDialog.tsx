/**
 * Link a vendor dashboard session to a stored xingchi API-key account.
 *
 * A key alone cannot read quota/check-in; this dialog is the bridge. Password
 * login is the primary path (the gateway drives the local browser over CDP),
 * and pasting a token pair from devtools is the fallback when no browser is
 * installed. Nothing here logs the password, and remembering it is opt-in.
 */
import { KeyRound, Loader2, LogIn } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Inline } from "../../components/ui/inline";
import { Input } from "../../components/ui/input";
import type { ApiErrorShape } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers";
import {
  useLinkXingchiSession,
  useXingchiLinkOptions,
  type XingchiLinkRequest,
} from "../../lib/hooks/quota";
import { toast } from "../../lib/toast";

export type LinkTab = "password" | "token";

export function initialLinkTab(browserReady: boolean): LinkTab {
  return browserReady ? "password" : "token";
}

const PROGRESS_STAGES = [
  "Launching browser…",
  "Loading the vendor login page…",
  "Waiting for Turnstile…",
  "Submitting and capturing the session…",
];

/** Step names the gateway reports when a password login gives up. */
const STEP_LABELS: Readonly<Record<string, string>> = {
  launch: "start the browser",
  page_load: "load the vendor login page",
  turnstile: "clear Cloudflare Turnstile",
  submit: "submit the login form",
  capture: "capture the session",
};

function errorStep(error: ApiErrorShape): string | null {
  const step = error.details?.["step"];
  return typeof step === "string" ? step : null;
}

export function linkErrorMessage(error: ApiErrorShape): string {
  switch (error.code) {
    case "browser_unavailable":
      return "Server-side browser login is unavailable on this gateway. Use the Paste token tab instead.";
    case "turnstile_failed":
      return "Turnstile never completed. Retry, or paste a token captured from the dashboard.";
    case "bad_credentials":
      return "The vendor rejected that email and password.";
    case "timeout":
      return "The login timed out. Retry, or paste a token.";
    case "token_expired":
      return "That access token has expired. Copy a fresh one from the dashboard.";
    case "profile_rejected":
      return "The vendor did not accept that token.";
    case "email_mismatch":
      return "This account is already linked to a different email. Relink that address instead.";
    default:
      return getErrorMessage(error, "The session could not be linked.");
  }
}

/** Formats the rejected code next to the message so the operator can act on it. */
function errorCode(error: ApiErrorShape | null): string | null {
  return error !== null && typeof error.code === "string" ? error.code : null;
}

export function XingchiLinkSessionDialog({
  open,
  providerAccountId,
  defaultEmail,
  onClose,
  onLinked,
}: {
  readonly open: boolean;
  readonly providerAccountId: string | null;
  readonly defaultEmail: string | null;
  readonly onClose: () => void;
  readonly onLinked?: () => void;
}): ReactNode {
  const options = useXingchiLinkOptions(open);
  const link = useLinkXingchiSession();
  // Three states, not two: the probe may not have answered yet, may have
  // failed, or may have said "no browser". Only the last one is a reason to
  // steer the operator away from the password tab — an unanswered probe must
  // not disable the button, because that is exactly how the dialog can sit
  // there unusable while the gateway does have Chrome.
  const browserKnown = options.data !== undefined;
  const browserReady = options.data?.browser === true;
  const browserProbeFailed = options.isError;
  const [tab, setTab] = useState<LinkTab>(initialLinkTab(browserReady));
  const [email, setEmail] = useState(defaultEmail ?? "");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [stage, setStage] = useState(0);
  const [result, setResult] = useState<{ email: string; plan: string; balance: number | null } | null>(
    null,
  );

  // Default tab follows the server's answer once it lands; once the operator
  // picks a tab, their choice wins.
  const [tabPinned, setTabPinned] = useState(false);
  useEffect(() => {
    if (!tabPinned && options.data !== undefined) {
      setTab(initialLinkTab(options.data.browser));
    }
  }, [options.data, tabPinned]);

  useEffect(() => {
    if (!link.isPending) {
      setStage(0);
      return;
    }
    const timer = setInterval(() => {
      setStage((current) => Math.min(PROGRESS_STAGES.length - 1, current + 1));
    }, 10_000);
    return () => clearInterval(timer);
  }, [link.isPending]);

  const reset = () => {
    setPassword("");
    setAccessToken("");
    setRefreshToken("");
    setResult(null);
    link.reset();
  };

  const close = () => {
    reset();
    onClose();
  };

  const submit = () => {
    const request: XingchiLinkRequest =
      tab === "password"
        ? {
            providerAccountId: providerAccountId ?? undefined,
            email: email.trim(),
            password,
            rememberPassword: remember,
          }
        : {
            providerAccountId: providerAccountId ?? undefined,
            email: email.trim().length > 0 ? email.trim() : undefined,
            accessToken: accessToken.trim(),
            ...(refreshToken.trim().length > 0 ? { refreshToken: refreshToken.trim() } : {}),
          };
    if (tab === "password" && (email.trim().length === 0 || password.length === 0)) {
      toast.error("Login needs both email and password");
      return;
    }
    if (tab === "token" && accessToken.trim().length === 0) {
      toast.error("Paste the dashboard access token first");
      return;
    }
    link.mutate(request, {
      onSuccess: (response) => {
        setResult({ email: response.email, plan: response.plan, balance: response.balance });
        toast.success("Vendor session linked", `${response.email} · ${response.plan}`);
        onLinked?.();
      },
    });
  };

  const error = link.error as ApiErrorShape | null;
  const code = errorCode(error);
  const step = error === null ? null : errorStep(error);
  const stepLabel = step === null ? null : (STEP_LABELS[step] ?? step);

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Add vendor session"
      description="Quota, rebates and the lucky wheel come from the vendor dashboard session, not the API key."
      width={560}
      footer={
        result !== null ? (
          <Button variant="primary" size="sm" onClick={close}>
            Done
          </Button>
        ) : (
          <Inline gap="8px">
            <Button variant="secondary" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={link.isPending ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
              disabled={link.isPending}
              onClick={submit}
            >
              {tab === "password" ? "Log in" : "Link token"}
            </Button>
          </Inline>
        )
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "12px", padding: "2px 0" }}>
        <Inline gap="6px">
          <Button
            variant={tab === "password" ? "primary" : "ghost"}
            size="sm"
            icon={<LogIn size={13} />}
            onClick={() => {
              setTabPinned(true);
              setTab("password");
            }}
          >
            Login with email + password
          </Button>
          <Button
            variant={tab === "token" ? "primary" : "ghost"}
            size="sm"
            icon={<KeyRound size={13} />}
            onClick={() => {
              setTabPinned(true);
              setTab("token");
            }}
          >
            Paste token
          </Button>
        </Inline>

        {result !== null ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              padding: "10px 12px",
              border: "1px solid var(--status-success)",
              borderRadius: "10px",
              background: "color-mix(in srgb, var(--status-success) 10%, transparent)",
            }}
          >
            <Inline gap="8px">
              <Badge tone="ok">session linked</Badge>
              <span style={{ fontSize: "12.5px", fontWeight: 600 }}>{result.email}</span>
            </Inline>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              Plan: {result.plan}
              {result.balance !== null
                ? ` · balance ${result.balance.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
                : ""}
            </span>
          </div>
        ) : tab === "password" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {!browserKnown ? (
              <Inline gap="8px">
                <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                  {browserProbeFailed
                    ? "Could not check for a local browser on this gateway."
                    : "Checking browser support…"}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void options.refetch()}
                  disabled={options.isFetching}
                >
                  Check again
                </Button>
              </Inline>
            ) : !browserReady ? (
              <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)" }}>
                This gateway found no local Chrome or Edge, so it cannot drive the Turnstile
                login. Open the dashboard in your browser, copy the access token, and use the
                Paste token tab.
              </p>
            ) : (
              <p style={{ margin: 0, fontSize: "11.5px", color: "var(--text-tertiary)" }}>
                A throwaway Chrome profile opens on the gateway (headless servers get a virtual
                display), types the credentials into the vendor form, clicks the Cloudflare
                Turnstile checkbox, reads the session and closes itself. Takes up to two minutes.
              </p>
            )}
            <Input
              label="Vendor email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="off"
            />
            <Input
              label="Vendor password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="off"
              showPasswordToggle
            />
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              Remember password for auto-repair (stored 0600 next to the credentials store)
            </label>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <p style={{ margin: 0, fontSize: "11.5px", color: "var(--text-tertiary)" }}>
              Dashboard → DevTools → Application → Local Storage → `auth_token` and
              `refresh_token` on xingchiapi.com.
            </p>
            <Input
              label="Vendor email (optional)"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
            />
            <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)" }}>
                Access token
              </span>
              <textarea
                value={accessToken}
                onChange={(event) => setAccessToken(event.target.value)}
                rows={3}
                spellCheck={false}
                style={{
                  borderRadius: "10px",
                  border: "1px solid var(--inner-border)",
                  background: "var(--input-bg)",
                  padding: "8px 10px",
                  fontFamily: "var(--font-mono)",
                  fontSize: "11.5px",
                  color: "var(--text-primary)",
                  resize: "vertical",
                }}
              />
            </label>
            <Input
              label="Refresh token (optional)"
              value={refreshToken}
              onChange={(event) => setRefreshToken(event.target.value)}
              autoComplete="off"
            />
          </div>
        )}

        {link.isPending ? (
          <Inline gap="8px">
            <Loader2 size={13} className="animate-spin" />
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              {tab === "password" ? PROGRESS_STAGES[stage] : "Validating token…"}
            </span>
          </Inline>
        ) : null}
        {error !== null ? (
          <p style={{ margin: 0, fontSize: "12px", color: "var(--error)" }}>
            {linkErrorMessage(error)}
            {stepLabel !== null ? ` Failed while trying to ${stepLabel}.` : ""}
            {code !== null ? (
              <span style={{ color: "var(--text-tertiary)" }}>
                {" "}({code}
                {step !== null ? ` · ${step}` : ""})
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
