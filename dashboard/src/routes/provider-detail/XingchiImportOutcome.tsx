/**
 * Outcome line for one vendor-key import run.
 *
 * The import response is already sanitized server-side — names and statuses
 * only, no ids, no key material. This component renders it verbatim; nothing
 * here may widen what the backend chose to expose.
 */
import type { ReactNode } from "react";
import type { XingchiKeyImportResponse, XingchiKeyImportResult } from "../../lib/hooks/xingchi-key-creation";
import { Button } from "../../components/ui/button";

const STATUS_LABEL: Readonly<Record<XingchiKeyImportResult["status"], string>> = {
  imported: "imported",
  duplicate: "already saved",
  unavailable: "secret unavailable",
  failed: "failed",
};

const STATUS_COLOR: Readonly<Record<XingchiKeyImportResult["status"], string>> = {
  imported: "var(--success-text, var(--text-primary))",
  duplicate: "var(--text-tertiary)",
  unavailable: "var(--text-secondary)",
  failed: "var(--danger-text, var(--text-primary))",
};

/** "3 imported, 1 already saved" — omits zero buckets. */
export function importSummaryText(response: XingchiKeyImportResponse): string {
  const parts: string[] = [];
  if (response.imported > 0) parts.push(`${response.imported} imported`);
  if (response.duplicates > 0) parts.push(`${response.duplicates} already saved`);
  if (response.unavailable > 0) parts.push(`${response.unavailable} unavailable`);
  if (response.failed > 0) parts.push(`${response.failed} failed`);
  return parts.length > 0 ? parts.join(", ") : "No keys found for this account.";
}

/** Non-imported entries worth showing, capped so one bad run cannot flood the card. */
export function importAttentionResults(results: readonly XingchiKeyImportResult[]): XingchiKeyImportResult[] {
  return results.filter((result) => result.status !== "imported").slice(0, 5);
}

/** Only a vendor/network failure can succeed on a second attempt; masked keys cannot. */
export function importRetryable(response: XingchiKeyImportResponse): boolean {
  return response.failed > 0;
}

export function XingchiImportOutcome({ response, onRetry, retryPending }: {
  readonly response: XingchiKeyImportResponse;
  readonly onRetry: () => void;
  readonly retryPending: boolean;
}): ReactNode {
  const attention = importAttentionResults(response.results);
  return (
    <div style={{ flexBasis: "100%", fontSize: "11px", color: "var(--text-secondary)", display: "grid", gap: "4px" }}>
      <span>{importSummaryText(response)}</span>
      {response.routingRefreshWarning === true ? (
        <span>Keys saved, routing refresh could not be confirmed.</span>
      ) : null}
      {response.unavailable > 0 ? (
        <span style={{ color: STATUS_COLOR.unavailable }}>
          {response.unavailable} unavailable: Secret unavailable in the vendor response; add the saved key manually in Add Account.
        </span>
      ) : null}
      {attention.map((result, index) => (
        <span key={`${index}-${result.name}`} style={{ color: STATUS_COLOR[result.status] }}>
          {result.name}: {STATUS_LABEL[result.status]}
        </span>
      ))}
      {importRetryable(response) ? (
        <span>
          <Button variant="secondary" size="sm" disabled={retryPending} onClick={onRetry}>
            {retryPending ? "Waiting…" : "Retry import"}
          </Button>
        </span>
      ) : null}
    </div>
  );
}
