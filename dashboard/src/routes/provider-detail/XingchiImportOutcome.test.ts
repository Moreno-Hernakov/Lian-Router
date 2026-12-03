import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { XingchiImportOutcome, importSummaryText, importAttentionResults, importRetryable } from "./XingchiImportOutcome";

const okResponse = { imported: 1, duplicates: 0, unavailable: 0, failed: 0, results: [] } as const;

describe("import summary text", () => {
  test("joins non-zero buckets and omits zero ones", () => {
    expect(importSummaryText({ imported: 3, duplicates: 1, unavailable: 0, failed: 2, results: [] }))
      .toBe("3 imported, 1 already saved, 2 failed");
  });

  test("all-zero response reports nothing found", () => {
    expect(importSummaryText({ imported: 0, duplicates: 0, unavailable: 0, failed: 0, results: [] }))
      .toBe("No keys found for this account.");
  });
});

describe("import attention results", () => {
  test("keeps only non-imported entries", () => {
    const results = [
      { name: "a", status: "imported" as const },
      { name: "b", status: "duplicate" as const },
      { name: "c", status: "unavailable" as const },
      { name: "d", status: "failed" as const },
    ];
    expect(importAttentionResults(results).map((r) => r.name)).toEqual(["b", "c", "d"]);
  });

  test("caps the rendered list at five rows", () => {
    const results = Array.from({ length: 9 }, (_, i) => ({ name: `k${i}`, status: "failed" as const }));
    expect(importAttentionResults(results)).toHaveLength(5);
  });
});

describe("import retryability", () => {
  test("a failed run can succeed on retry", () => {
    expect(importRetryable({ imported: 0, duplicates: 0, unavailable: 0, failed: 1, results: [] })).toBe(true);
  });

  test("masked secrets alone do not offer retry", () => {
    expect(importRetryable({ imported: 2, duplicates: 1, unavailable: 3, failed: 0, results: [] })).toBe(false);
  });

  test("a clean run offers no retry", () => {
    expect(importRetryable({ imported: 4, duplicates: 0, unavailable: 0, failed: 0, results: [] })).toBe(false);
  });
});

describe("unavailable outcome copy", () => {
  test("states the response fact, not a vendor capability claim", () => {
    const response = {
      imported: 0, duplicates: 0, unavailable: 2, failed: 0,
      results: [{ name: "k1", status: "unavailable" }, { name: "k2", status: "unavailable" }],
    } as const;
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(XingchiImportOutcome, { response, onRetry: () => undefined, retryPending: false }),
    ));
    expect(markup).toContain("unavailable");
    expect(markup).not.toContain("does not expose");
    expect(markup).not.toContain("Xingchi does not");
    expect(markup).toContain("Add Account");
  });
});

describe("routing refresh warning", () => {
  test("shows the warning only when the flag is true", () => {
    const response = {
      imported: 2, duplicates: 0, unavailable: 0, failed: 0, routingRefreshWarning: true, results: [],
    } as const;
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(XingchiImportOutcome, { response, onRetry: () => undefined, retryPending: false }),
    ));
    expect(markup).toContain("Keys saved, routing refresh could not be confirmed.");
    expect(markup).not.toContain("Retry import");
  });

  test("absent or false flag renders no warning", () => {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(XingchiImportOutcome, { response: okResponse, onRetry: () => undefined, retryPending: false }),
    ));
    expect(markup).not.toContain("routing refresh could not be confirmed");
  });
});
