/**
 * Xingchi API-key onboarding.
 *
 * The gateway opens a visible Chrome window with a throwaway profile, the
 * operator signs in by hand, and the server captures the vendor token in
 * memory. This dialog only sees an opaque flow id. The created key is stored
 * server-side as an encrypted provider account; no key or vendor token is
 * rendered, cached, or written to browser storage here.
 */
import {
  Bot,
  Boxes,
  Check,
  Cpu,
  Loader2,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Inline } from "../../components/ui/inline";
import { Input } from "../../components/ui/input";
import { SearchableSelect } from "../../components/ui/searchable-select";
import { Switch } from "../../components/ui/switch";
import type { ApiErrorShape } from "../../lib/api";
import type {
  XingchiKeyCreationCategoryId,
  XingchiKeyCreateResponse,
  XingchiKeyCreationFlow,
} from "../../../../src/console/quota/xingchi-key-creation-contracts";
import {
  cancelXingchiKeyCreationFlow,
  useCreateXingchiKey,
  useStartXingchiKeyCreation,
  useXingchiKeyCreationFlow,
  useXingchiKeyOptions,
} from "../../lib/hooks/xingchi-key-creation";
import type { ProviderAccountResponse } from "../../lib/contracts";
import { getErrorMessage } from "../../lib/helpers";
import { queryKeys } from "../../lib/query-keys";
import { toast } from "../../lib/toast";
import { XingchiRemoteBrowser } from "./XingchiRemoteBrowser";

const CATEGORY_META: Readonly<Record<string, { label: string; icon: LucideIcon }>> = {
  anthropic: { label: "Anthropic", icon: Sparkles },
  openai: { label: "OpenAI", icon: Bot },
  chinese_ai: { label: "Chinese AI", icon: Cpu },
  other: { label: "Other", icon: Boxes },
};

const TEXTAREA_STYLE = {
  borderRadius: "10px",
  border: "1px solid var(--inner-border)",
  background: "var(--input-bg)",
  padding: "8px 10px",
  fontFamily: "var(--font-mono)",
  fontSize: "11.5px",
  color: "var(--text-primary)",
  resize: "vertical",
} as const;

function categoryMeta(id: string): { label: string; icon: LucideIcon } {
  return CATEGORY_META[id] ?? { label: id, icon: Boxes };
}

function formatRate(value: number): string | undefined {
  if (!Number.isFinite(value)) return undefined;
  return `${Math.round(value * 100) / 100}x`;
}

function optionalAmount(raw: string, label: string): number | undefined | string {
  if (raw.trim().length === 0) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return `${label} must be zero or more.`;
  return value;
}

function optionalDays(raw: string): number | undefined | string {
  if (raw.trim().length === 0) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return "Expiration must be a whole number of days.";
  return value;
}

function flowFailure(flow: XingchiKeyCreationFlow | undefined): string {
  if (flow === undefined) return "The login flow could not be read.";
  switch (flow.errorCode) {
    case "browser_unavailable":
      return "No Chrome or Edge is installed on this machine, so the gateway cannot open the login window.";
    case "browser_closed":
      return "The Chrome window was closed before the vendor login completed.";
    case "login_timeout":
      return "Sign-in timed out. Start again and finish in the Chrome window.";
    default:
      return flow.errorMessage ?? "The vendor login did not complete.";
  }
}

function formatExpiry(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "soon" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function XingchiKeyCreationDialog({
  onClose,
  onCreated,
  vendorSessionId,
  remoteBrowserEnabled = false,
}: {
  readonly onClose: () => void;
  readonly onCreated?: (account: ProviderAccountResponse) => void;
  readonly vendorSessionId?: string;
  readonly remoteBrowserEnabled?: boolean;
}): ReactNode {
  const start = useStartXingchiKeyCreation();
  const queryClient = useQueryClient();
  const [flowId, setFlowId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<XingchiKeyCreateResponse | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const flowIdRef = useRef<string | null>(null);
  const finishedRef = useRef(false);
  const closedRef = useRef(false);
  const startRequestedRef = useRef(false);
  const startGenerationRef = useRef(0);
  const flow = useXingchiKeyCreationFlow(flowId);
  const options = useXingchiKeyOptions(flowId, flow.data?.status === "ready");
  const create = useCreateXingchiKey(flowId ?? "");

  const [name, setName] = useState("");
  const [category, setCategory] = useState<XingchiKeyCreationCategoryId | "">("");
  const [groupId, setGroupId] = useState("");
  const [ipEnabled, setIpEnabled] = useState(false);
  const [ipText, setIpText] = useState("");
  const [customKeyEnabled, setCustomKeyEnabled] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const [quota, setQuota] = useState("");
  const [rateEnabled, setRateEnabled] = useState(false);
  const [rate5h, setRate5h] = useState("");
  const [rate1d, setRate1d] = useState("");
  const [rate7d, setRate7d] = useState("");
  const [expirationEnabled, setExpirationEnabled] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState("");

  const mountEpochRef = useRef(0);

  const resetForm = () => {
    setName("");
    setCategory("");
    setGroupId("");
    setIpEnabled(false);
    setIpText("");
    // The custom key is a secret the operator typed for one request; it must not
    // survive a reset and reappear in the next form.
    setCustomKey("");
    setCustomKeyEnabled(false);
    setQuota("");
    setRateEnabled(false);
    setRate5h("");
    setRate1d("");
    setRate7d("");
    setExpirationEnabled(false);
    setExpiresInDays("");
    setFormError(null);
    setCreated(null);
    create.reset();
  };

  const begin = () => {
    const generation = startGenerationRef.current + 1;
    startGenerationRef.current = generation;
    setStartError(null);
    setCreated(null);
    setFormError(null);
    void (async () => {
      try {
        const request = vendorSessionId ? { mode: "saved_session" as const, vendorSessionId } : { mode: "login" as const };
        const response = await start.mutateAsync(request);
        if (closedRef.current || generation !== startGenerationRef.current) {
          void cancelXingchiKeyCreationFlow(response.flowId).catch(() => undefined);
          return;
        }
        flowIdRef.current = response.flowId;
        setFlowId(response.flowId);
      } catch (error) {
        if (closedRef.current || generation !== startGenerationRef.current) return;
        setStartError(getErrorMessage(error as ApiErrorShape, vendorSessionId ? "Could not start key creation from this session." : "Could not start the browser login."));
      }
    })();
  };

  useEffect(() => {
    closedRef.current = false;
    const epoch = ++mountEpochRef.current;
    return () => {
      queueMicrotask(() => {
        if (mountEpochRef.current !== epoch) return;
        closedRef.current = true;
        startGenerationRef.current += 1;
        const id = flowIdRef.current;
        if (id !== null && !finishedRef.current) void cancelXingchiKeyCreationFlow(id).catch(() => undefined);
      });
    };
  }, []);

  useEffect(() => {
    if (!vendorSessionId || startRequestedRef.current) return;
    startRequestedRef.current = true;
    closedRef.current = false;
    begin();
  }, [vendorSessionId]);

  useEffect(() => {
    const status = flow.data?.status;
    if (["complete", "failed", "cancelled", "expired"].includes(status ?? "")) finishedRef.current = true;
    if (["failed", "cancelled", "expired"].includes(status ?? "")) {
      setCustomKey("");
      setCustomKeyEnabled(false);
      create.reset();
    }
    // `ready` means the vendor session is already persisted — the operator may
    // close the dialog without creating a key at all. The Accounts card reads
    // that session from its own query, so without this refresh a successful
    // browser login looks like it did nothing until the stale window expires.
    if (status === "ready") {
      void queryClient.invalidateQueries({ queryKey: queryKeys.quota.xingchiVendorSessions() });
    }
  }, [flow.data?.status, queryClient]);

  const close = () => {
    closedRef.current = true;
    startGenerationRef.current += 1;
    const id = flowIdRef.current;
    if (id !== null && !finishedRef.current) {
      void cancelXingchiKeyCreationFlow(id).catch(() => undefined);
    }
    finishedRef.current = true;
    flowIdRef.current = null;
    setFlowId(null);
    setCustomKey("");
    setCustomKeyEnabled(false);
    onClose();
  };

  const retry = () => {
    const id = flowIdRef.current;
    if (id !== null && !finishedRef.current) {
      void cancelXingchiKeyCreationFlow(id).catch(() => undefined);
    }
    queryClient.removeQueries({ queryKey: queryKeys.quota.xingchiKeyCreationFlow(id ?? "") });
    finishedRef.current = false;
    flowIdRef.current = null;
    setFlowId(null);
    resetForm();
    begin();
  };

  const selectCategory = (next: XingchiKeyCreationCategoryId) => {
    setCategory(next);
    setGroupId("");
    setFormError(null);
  };

  // With one available category there is no choice to make; select it so the
  // group picker is immediately useful. More than one stays unselected until
  // the operator chooses, matching the vendor form.
  useEffect(() => {
    const categories = options.data?.categories ?? [];
    if (categories.length === 1 && category.length === 0) {
      setCategory(categories[0]!.id);
    }
  }, [options.data, category]);

  const availableCategories = options.data?.categories ?? [];
  const selectedCategory = availableCategories.find((entry) => entry.id === category);
  const groupOptions = (selectedCategory?.groups ?? []).map((group) => ({
    value: group.id,
    label: group.name,
    ...(formatRate(group.rateMultiplier) === undefined
      ? {}
      : { badge: formatRate(group.rateMultiplier) }),
  }));

  const canCreate =
    flowId !== null &&
    name.trim().length > 0 &&
    category.length > 0 &&
    groupId.length > 0 &&
    !reconciling &&
    !options.isPending &&
    availableCategories.length > 0;

  const submit = () => {
    if (flowId === null) return;
    if (name.trim().length === 0) {
      setFormError("Name the key first.");
      return;
    }
    if (category.length === 0) {
      setFormError("Choose a provider category.");
      return;
    }
    if (groupId.length === 0) {
      setFormError("Choose a group.");
      return;
    }
    const quotaAmount = optionalAmount(quota, "Quota");
    if (typeof quotaAmount === "string") {
      setFormError(quotaAmount);
      return;
    }
    const rate5hAmount = optionalAmount(rate5h, "5-hour rate limit");
    if (typeof rate5hAmount === "string") {
      setFormError(rate5hAmount);
      return;
    }
    const rate1dAmount = optionalAmount(rate1d, "Daily rate limit");
    if (typeof rate1dAmount === "string") {
      setFormError(rate1dAmount);
      return;
    }
    const rate7dAmount = optionalAmount(rate7d, "Weekly rate limit");
    if (typeof rate7dAmount === "string") {
      setFormError(rate7dAmount);
      return;
    }
    const days = optionalDays(expiresInDays);
    if (typeof days === "string") {
      setFormError(days);
      return;
    }
    const trimmedCustomKey = customKey.trim();
    if (customKeyEnabled) {
      if (trimmedCustomKey.length < 16) {
        setFormError("Custom key must be at least 16 characters.");
        return;
      }
      if (!/^[A-Za-z0-9_-]+$/.test(trimmedCustomKey)) {
        setFormError("Custom key may contain only letters, numbers, hyphens, and underscores.");
        return;
      }
    }
    const ipWhitelist = ipText
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (ipEnabled && ipWhitelist.length === 0) {
      setFormError("Enter at least one IP address or range.");
      return;
    }
    setFormError(null);
    setReconciling(false);
    create.mutate(
      {
        name: name.trim(),
        category: category as XingchiKeyCreationCategoryId,
        groupId,
        ...(customKeyEnabled ? { customKey: trimmedCustomKey } : {}),
        ...(ipEnabled ? { ipWhitelist } : {}),
        ...(quotaAmount === undefined ? {} : { quotaUsd: quotaAmount }),
        ...(expirationEnabled && days !== undefined ? { expiresInDays: days } : {}),
        ...(rateEnabled && rate5hAmount !== undefined ? { rateLimit5hUsd: rate5hAmount } : {}),
        ...(rateEnabled && rate1dAmount !== undefined ? { rateLimit1dUsd: rate1dAmount } : {}),
        ...(rateEnabled && rate7dAmount !== undefined ? { rateLimit7dUsd: rate7dAmount } : {}),
      },
      {
        onSuccess: (response) => {
          finishedRef.current = true;
          setCreated(response);
          // The secret was one-shot input. Drop it from component state and
          // from the mutation variables as soon as the server has accepted it.
          setCustomKey("");
          setCustomKeyEnabled(false);
          toast.success("API key created", response.createdKeyName);
          onCreated?.(response.account);
          create.reset();
        },
        onError: () => {
          setCustomKey("");
          setCustomKeyEnabled(false);
          // A failed POST is not proof the vendor did not create the key. Read
          // the flow before offering a retry so the operator does not create a
          // duplicate; a flow that reached "complete" wins.
          setReconciling(true);
          void (async () => {
            try {
              const refreshed = await flow.refetch();
              const next = refreshed.data;
              if (
                flowId !== null &&
                next?.status === "complete" &&
                next.account !== null &&
                next.account !== undefined
              ) {
                finishedRef.current = true;
                setCreated({
                  flowId,
                  status: "complete",
                  account: next.account,
                  createdKeyName: name.trim(),
                });
                toast.success("API key created", name.trim());
                onCreated?.(next.account);
                return;
              }
              setFormError(
                "Could not confirm whether the key was created. The flow status was refreshed; check the account list before trying again.",
              );
            } finally {
              setReconciling(false);
              create.reset();
            }
          })();
        },
      },
    );
  };

  const status = flow.data?.status;
  const pending =
    start.isPending ||
    status === "starting" ||
    status === "awaiting_login" ||
    status === "validating" ||
    status === "verification_required" ||
    status === "creating" ||
    create.isPending;
  const failed =
    startError !== null ||
    status === "failed" ||
    status === "expired" ||
    status === "cancelled" ||
    flow.isError;
  const successAccount = created?.account ?? flow.data?.account ?? null;

  let footer: ReactNode;
  if (created !== null || status === "complete") {
    footer = (
      <Button variant="primary" size="sm" onClick={close}>
        Done
      </Button>
    );
  } else if (failed) {
    footer = (
      <Inline gap="8px">
        <Button variant="secondary" size="sm" onClick={close}>
          Close
        </Button>
        <Button variant="primary" size="sm" onClick={retry} disabled={start.isPending}>
          Start again
        </Button>
      </Inline>
    );
  } else if (status === "ready") {
    footer = (
      <Inline gap="8px">
        <Button variant="secondary" size="sm" onClick={close} disabled={create.isPending}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={submit}
          disabled={create.isPending || !canCreate}
          icon={create.isPending ? <Loader2 size={13} className="animate-spin" /> : undefined}
        >
          {create.isPending ? "Creating…" : reconciling ? "Checking…" : "Create"}
        </Button>
      </Inline>
    );
  } else {
    footer = (
      <Button variant="secondary" size="sm" onClick={close} disabled={create.isPending}>
        Cancel
      </Button>
    );
  }

  return (
    <Dialog
      open
      onClose={close}
      title="Create API Key"
      description={remoteBrowserEnabled ? "Sign in to Xingchi in the browser running on this server, then create an API key saved to this tenant." : "Sign in to Xingchi in the Chrome window, then create an API key saved to this tenant."}
      width={560}
      footer={footer}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "14px", padding: "2px 0" }}>
        {created !== null || status === "complete" ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "12px",
              borderRadius: "10px",
              border: "1px solid var(--status-success)",
              background: "color-mix(in srgb, var(--status-success) 10%, transparent)",
            }}
          >
            <Inline gap="8px">
              <Badge tone="ok">account saved</Badge>
              <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                {successAccount?.label ?? created?.createdKeyName ?? "Xingchi account"}
              </span>
            </Inline>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              {created?.createdKeyName ?? "The API key"} is stored encrypted with this tenant. Its
              secret is not shown in the browser.
            </span>
          </div>
        ) : startError !== null ? (
          <div role="alert" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "13px", fontWeight: 600 }}>Browser login unavailable</span>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{startError}</span>
          </div>
        ) : failed ? (
          <div role="alert" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "13px", fontWeight: 600 }}>
              {status === "expired"
                ? "Login expired"
                : status === "cancelled"
                  ? "Login cancelled"
                  : "Login did not finish"}
            </span>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              {status === "expired"
                ? "The vendor login window timed out before it completed. Start again to retry."
                : status === "cancelled"
                  ? "The browser login was cancelled. Start again when you are ready."
                  : flow.error?.status === 404
                    ? "This login flow ended or is not available for this tenant."
                    : flowFailure(flow.data)}
            </span>
          </div>
        ) : status === undefined && !start.isPending && !startError ? (
          <div role="status" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{remoteBrowserEnabled ? "Sign in to Xingchi in the browser running on this server to create a tenant-scoped API key." : "Sign in to Xingchi in a separate Chrome window to create a tenant-scoped API key."}</span>
            <Button variant="primary" size="sm" onClick={() => { closedRef.current = false; startRequestedRef.current = true; begin(); }} disabled={start.isPending}>Login with browser</Button>
          </div>
        ) : pending && status !== "ready" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "6px 0" }}>
            <div role="status" aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <Inline gap="8px">
              <Loader2 size={15} className="animate-spin" />
              <span style={{ fontSize: "13px", fontWeight: 600 }}>
                {start.isPending || status === "starting"
                  ? "Opening Chrome…"
                  : status === "validating"
                    ? "Confirming the vendor session…"
                    : status === "creating"
                      ? "Creating the API key…"
                      : status === "verification_required"
                        ? "Verify your email with Xingchi…"
                        : "Waiting for sign-in…"}
              </span>
            </Inline>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              {status === "verification_required"
                ? "Complete email verification in the vendor browser. The account is not connected until the vendor confirms verification."
                : status === "awaiting_login"
                  ? remoteBrowserEnabled
                    ? "Sign in to Xingchi in the browser running on this server. This dialog continues automatically; closing the dialog cancels the flow."
                    : "Sign in to Xingchi in the Chrome window. This dialog continues automatically; closing that window cancels the flow."
                  : "The gateway keeps the vendor token server-side. Nothing is stored in this browser tab."}
            </span>
            {flow.data?.expiresAt !== undefined ? (
              <span style={{ fontSize: "11.5px", color: "var(--text-tertiary)" }}>
                Session expires at {formatExpiry(flow.data.expiresAt)}.
              </span>
            ) : null}
            </div>
            {remoteBrowserEnabled && vendorSessionId === undefined && flowId !== null
              && (status === "awaiting_login" || status === "verification_required") ? (
              <XingchiRemoteBrowser flowId={flowId} active />
            ) : null}
          </div>
        ) : status === "ready" ? (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Vendor session ready</span>
              <span style={{ fontSize: "11.5px", color: "var(--text-secondary)" }}>
                {flow.data?.accountEmail !== null && flow.data?.accountEmail !== undefined
                  ? `Signed in as ${flow.data.accountEmail}. `
                  : ""}
                Only groups this account can use are listed.
              </span>
            </div>

            <Input
              id="xingchi-key-name"
              label="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="My API Key"
              autoComplete="off"
              disabled={create.isPending}
            />

            <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
              <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)" }}>
                Provider
              </span>
              {options.isPending ? (
                <Inline gap="8px">
                  <Loader2 size={13} className="animate-spin" />
                  <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    Loading available groups…
                  </span>
                </Inline>
              ) : options.isError ? (
                <div role="alert" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <span style={{ fontSize: "12px", color: "var(--error)" }}>
                    {getErrorMessage(options.error, "Could not read the vendor groups.")}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void options.refetch()}
                    disabled={options.isFetching}
                  >
                    Retry groups
                  </Button>
                </div>
              ) : availableCategories.length === 0 ? (
                <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                  This vendor account exposes no API-key groups.
                </span>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Provider category"
                  style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}
                >
                  {availableCategories.map((entry) => {
                    const meta = categoryMeta(entry.id);
                    const Icon = meta.icon;
                    const selected = entry.id === category;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => selectCategory(entry.id)}
                        disabled={create.isPending}
                        style={{
                          position: "relative",
                          flex: "1 1 100px",
                          minWidth: "100px",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: "6px",
                          padding: "14px 8px",
                          borderRadius: "12px",
                          border: `1px solid ${selected ? "var(--accent)" : "var(--inner-border)"}`,
                          background: selected ? "var(--accent-soft)" : "var(--surface-2)",
                          color: selected ? "var(--accent)" : "var(--text-secondary)",
                          cursor: "pointer",
                          fontSize: "12px",
                          fontWeight: 600,
                        }}
                      >
                        <Icon size={18} aria-hidden="true" />
                        <span>{meta.label}</span>
                        {selected ? (
                          <Check
                            size={13}
                            aria-hidden="true"
                            style={{ position: "absolute", top: "7px", right: "7px" }}
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
              {category.length > 0 ? (
                <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
                  Choose an available {categoryMeta(category).label} group.
                </span>
              ) : null}
            </div>

            <SearchableSelect
              label="Group"
              value={groupId}
              onValueChange={setGroupId}
              options={groupOptions}
              placeholder={selectedCategory === undefined ? "Select a provider first" : "Select a group"}
              searchPlaceholder="Search groups…"
              emptyMessage="No groups in this category"
              disabled={selectedCategory === undefined || create.isPending}
            />

            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <Switch
                id="xingchi-key-custom"
                label="Custom Key"
                checked={customKeyEnabled}
                onChange={setCustomKeyEnabled}
                disabled={create.isPending}
              />
              {customKeyEnabled ? (
                <Input
                  id="xingchi-key-custom-value"
                  label="Key value"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  value={customKey}
                  onChange={(event) => setCustomKey(event.target.value)}
                  placeholder="Enter at least 16 characters"
                  disabled={create.isPending}
                />
              ) : null}
              <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
                Optional. Sent only with this request and never shown again.
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <Switch
                id="xingchi-key-ip-restriction"
                label="IP Restriction"
                checked={ipEnabled}
                onChange={setIpEnabled}
                disabled={create.isPending}
              />
              {ipEnabled ? (
                <textarea
                  value={ipText}
                  onChange={(event) => setIpText(event.target.value)}
                  rows={2}
                  spellCheck={false}
                  placeholder="One IP or CIDR range per line"
                  aria-label="Allowed IP addresses"
                  disabled={create.isPending}
                  style={TEXTAREA_STYLE}
                />
              ) : null}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
              <Input
                id="xingchi-key-quota"
                label="Quota Limit"
                hint="USD"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={quota}
                onChange={(event) => setQuota(event.target.value)}
                placeholder="Enter quota limit in USD"
                disabled={create.isPending}
              />
              <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
                Maximum this key can spend. 0 or empty is unlimited.
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <Switch
                id="xingchi-key-rate-limit"
                label="Rate Limit"
                checked={rateEnabled}
                onChange={setRateEnabled}
                disabled={create.isPending}
              />
              {rateEnabled ? (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                    gap: "8px",
                  }}
                >
                  <Input
                    id="xingchi-key-rate-5h"
                    label="5 hours"
                    hint="USD"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={rate5h}
                    onChange={(event) => setRate5h(event.target.value)}
                    disabled={create.isPending}
                  />
                  <Input
                    id="xingchi-key-rate-1d"
                    label="1 day"
                    hint="USD"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={rate1d}
                    onChange={(event) => setRate1d(event.target.value)}
                    disabled={create.isPending}
                  />
                  <Input
                    id="xingchi-key-rate-7d"
                    label="7 days"
                    hint="USD"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={rate7d}
                    onChange={(event) => setRate7d(event.target.value)}
                    disabled={create.isPending}
                  />
                </div>
              ) : null}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <Switch
                id="xingchi-key-expiration"
                label="Expiration"
                checked={expirationEnabled}
                onChange={setExpirationEnabled}
                disabled={create.isPending}
              />
              {expirationEnabled ? (
                <Input
                  id="xingchi-key-expires-days"
                  label="Expires in"
                  hint="days"
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={expiresInDays}
                  onChange={(event) => setExpiresInDays(event.target.value)}
                  placeholder="30"
                  disabled={create.isPending}
                />
              ) : null}
            </div>
          </>
        ) : null}

        {formError !== null ? (
          <p role="alert" style={{ margin: 0, fontSize: "12px", color: "var(--error)" }}>
            {formError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
