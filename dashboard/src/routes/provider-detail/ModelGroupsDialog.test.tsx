import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelGroup } from "../../lib/contracts";
import { ModelGroupsContent } from "./ModelGroupsDialog";

const TWO_GROUPS: readonly ModelGroup[] = [
  {
    group: "anthropic",
    label: "Anthropic models",
    modelIds: ["claude-opus-4-8", "claude-opus-5"],
    accounts: [
      {
        id: "acct-claude",
        label: "anthropic key",
        email: "liaan.isforgaming@gmail.com",
        modelIds: ["claude-opus-4-8", "claude-opus-5"],
      },
    ],
    keyCount: 1,
  },
  {
    group: "openai",
    label: "OpenAI models",
    modelIds: ["gpt-6.1-sol"],
    accounts: [
      {
        id: "acct-openai",
        label: "openai key",
        email: "liaan.isforgaming@gmail.com",
        modelIds: ["gpt-6.1-sol"],
      },
    ],
    keyCount: 1,
  },
];

function render(groups: readonly ModelGroup[], pending = false): string {
  return renderToStaticMarkup(
    createElement(ModelGroupsContent, {
      groups,
      pending,
      error: null,
      syncingAccountId: null,
      onSyncAccount: () => undefined,
    }),
  );
}

describe("model groups dialog", () => {
  test("renders every inferred group with its model and key counts", () => {
    const markup = render(TWO_GROUPS);
    expect(markup).toContain("Anthropic models");
    expect(markup).toContain("OpenAI models");
    expect(markup).toContain("2 models");
    expect(markup).toContain("1 model");
    expect(markup).toContain("1 key");
    // Account rows carry the label, the vendor email and the model chips.
    expect(markup).toContain("anthropic key");
    expect(markup).toContain("openai key");
    expect(markup).toContain("liaan.isforgaming@gmail.com");
    expect(markup).toContain("claude-opus-4-8");
    expect(markup).toContain("gpt-6.1-sol");
    // The inference is disclosed, never presented as vendor metadata.
    expect(markup).toContain("inferred from model family");
  });

  test("an unsynced key is shown as serving no listed model yet", () => {
    const markup = render([
      {
        group: "unknown",
        label: "Not synced",
        modelIds: [],
        accounts: [{ id: "acct-new", label: "new key", email: null, modelIds: [] }],
        keyCount: 1,
      },
    ]);
    expect(markup).toContain("Not synced");
    expect(markup).toContain("not synced yet");
  });

  test("pending state renders a placeholder instead of an empty state", () => {
    const markup = render([], true);
    expect(markup).toContain("Reading account catalogs");
  });
});
