import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { queryKeys } from "../lib/query-keys";
import type { BlockedIp } from "../lib/hooks/share-blocks";
import BlockedUsers from "./BlockedUsers";

const blocks: readonly BlockedIp[] = [
  {
    id: "block-1",
    ip: "203.0.113.9",
    ipKey: "v4:3397390089",
    label: "Team shared key",
    reason: "repeated abuse",
    createdAt: "2026-11-20T10:00:00.000Z",
    releaseAt: null,
  },
  {
    id: "block-2",
    ip: "10.0.0.0/8",
    ipKey: "v4cidr:167772160/8",
    label: null,
    reason: null,
    createdAt: "2026-11-21T10:00:00.000Z",
    releaseAt: "2026-12-01T00:00:00.000Z",
  },
];

function render(seed: readonly BlockedIp[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.shareBlocks.all, seed);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(BlockedUsers)),
  );
}

describe("blocked-users console page", () => {
  test("lists blocked IPs and CIDR ranges with key, reason, and unblock action", () => {
    const markup = render(blocks);
    expect(markup).toContain("203.0.113.9");
    expect(markup).toContain("10.0.0.0/8");
    expect(markup).toContain("Team shared key");
    expect(markup).toContain("repeated abuse");
    expect(markup).toContain("v4cidr:167772160/8");
    expect(markup).toContain("Unblock");
    expect(markup).toContain("Block address");
  });

  test("renders the empty state when no address is blocked", () => {
    const markup = render([]);
    expect(markup).toContain("No blocked addresses");
    expect(markup).not.toContain("blocked-table");
  });
});
