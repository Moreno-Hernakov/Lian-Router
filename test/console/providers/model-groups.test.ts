import { describe, expect, test } from "bun:test";
import {
  accountCatalogModelIds,
  accountServesModel,
  parseAccountModelCatalog,
  type AccountModelCatalogEntry,
} from "../../../src/providers/discovery/account-catalog";
import {
  buildModelGroups,
  inferModelGroup,
  modelGroupsFromAccountRows,
} from "../../../src/console/providers/catalog/model-groups";

const ENTRY: AccountModelCatalogEntry = {
  modelId: "claude-opus-5",
  endpointPath: "/v1/responses",
  wireFamily: "responses",
  syncedAt: "2026-12-01T00:00:00.000Z",
};

describe("account model catalog", () => {
  test("parses well-formed entries and drops malformed ones", () => {
    const parsed = parseAccountModelCatalog([
      ENTRY,
      null,
      "nope",
      { modelId: 7 },
      { modelId: "gpt-6.1-sol", wireFamily: "not-a-wire" },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual(ENTRY);
    expect(parsed[1]?.wireFamily).toBe("chat");
  });

  test("an empty or unreadable catalog serves every model (back-compat)", () => {
    expect(accountServesModel([], "gpt-6.1-sol")).toBe(true);
    expect(accountServesModel(null, "gpt-6.1-sol")).toBe(true);
    expect(accountServesModel("garbage", "gpt-6.1-sol")).toBe(true);
  });

  test("a populated catalog excludes models it does not list", () => {
    expect(accountServesModel([ENTRY], "claude-opus-5")).toBe(true);
    expect(accountServesModel([ENTRY], "gpt-6.1-sol")).toBe(false);
    expect(accountCatalogModelIds([ENTRY, { ...ENTRY, modelId: "claude-opus-4-8" }])).toEqual([
      "claude-opus-5",
      "claude-opus-4-8",
    ]);
  });
});

describe("model group inference", () => {
  test("families map to the inferred group", () => {
    expect(inferModelGroup(["claude-opus-5", "claude-opus-4-8"])).toBe("anthropic");
    expect(inferModelGroup(["gpt-6.1-sol"])).toBe("openai");
    expect(inferModelGroup(["o3-mini"])).toBe("openai");
    expect(inferModelGroup(["gemini-3-pro"])).toBe("google");
    expect(inferModelGroup([])).toBe("unknown");
    expect(inferModelGroup(["claude-opus-5", "gpt-6.1-sol"])).toBe("mixed");
  });

  test("two keys on different groups produce two groups with counts", () => {
    const groups = buildModelGroups([
      { id: "acct-openai", label: "openai key", email: "ops@example.com", modelIds: ["gpt-6.1-sol"] },
      { id: "acct-claude", label: "anthropic key", email: "ops@example.com", modelIds: ["claude-opus-5", "claude-opus-4-8"] },
    ]);
    expect(groups.map((group) => group.group)).toEqual(["anthropic", "openai"]);
    expect(groups[0]).toMatchObject({
      label: "Anthropic models",
      keyCount: 1,
      modelIds: ["claude-opus-4-8", "claude-opus-5"],
    });
    expect(groups[1]?.accounts[0]?.label).toBe("openai key");
  });

  test("two keys in the same group collapse into one group with keyCount 2", () => {
    const groups = buildModelGroups([
      { id: "a", label: "claude A", email: "ops@example.com", modelIds: ["claude-opus-5"] },
      { id: "b", label: "claude B", email: "ops@example.com", modelIds: ["claude-opus-4-8"] },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.keyCount).toBe(2);
    expect(groups[0]?.modelIds).toEqual(["claude-opus-4-8", "claude-opus-5"]);
  });

  test("unsynced accounts stay visible under 'unknown'", () => {
    const response = modelGroupsFromAccountRows("xingchi", [
      { id: "a", label: "new key", accountEmail: "ops@example.com", modelCatalog: [] },
    ]);
    expect(response.providerId).toBe("xingchi");
    expect(response.groups[0]).toMatchObject({ group: "unknown", label: "Not synced", keyCount: 1 });
  });
});
