import { describe, expect, test } from "bun:test";
import type { AppealStorePort } from "../../../src/console/automation/appeal/contracts";
import { APPEAL_PROVIDER_IDS, isZcodeAppealProvider, normalizeAppealProviderId } from "../../../src/console/automation/appeal/contracts";
import { runAppealPass } from "../../../src/console/automation/appeal/service";
import { defaultAppealMessage } from "../../../src/console/automation/appeal/upstream";
import { defaultZcodeAppealMessage } from "../../../src/console/automation/appeal/zcode-sender";
import { sendZcodeAppeal, zcodeAppealDeviceId } from "../../../src/providers/integrations/zcode/zcode-appeal";

const NOW = new Date("2026-11-29T00:00:00.000Z");

/** Minimal store: the pass only picks, records, and reads nothing else here. */
function recordingStore(rows: readonly { id: string; label: string }[]) {
  const recorded: Array<{ accountId: string; ticketId: string | null; feedbackId: number | null; succeeded: boolean }> = [];
  const store = {
    async pickBannedAccounts() {
      return rows;
    },
    async recordAppeal(args: {
      accountId: string;
      succeeded: boolean;
      feedbackId: number | null;
      ticketId: string | null;
    }) {
      recorded.push({
        accountId: args.accountId,
        ticketId: args.ticketId,
        feedbackId: args.feedbackId,
        succeeded: args.succeeded,
      });
    },
  } as unknown as AppealStorePort;
  return { store, recorded };
}

describe("zcode appeal provider selection", () => {
  test("zcode is an appealable provider and the default stays CodeBuddy", () => {
    expect(APPEAL_PROVIDER_IDS).toContain("zcode");
    expect(normalizeAppealProviderId(undefined)).toBe("cb");
    expect(normalizeAppealProviderId("ZCode")).toBe("zcode");
    expect(isZcodeAppealProvider("zcode")).toBe(true);
    expect(isZcodeAppealProvider("cb")).toBe(false);
  });

  test("an unknown provider is a request error, not an empty list", () => {
    expect(() => normalizeAppealProviderId("nope")).toThrow();
  });

  test("the default message names the plan-lane suspension, not a content block", () => {
    const zcode = defaultZcodeAppealMessage("someone@example.com");
    expect(zcode).toContain("someone@example.com");
    expect(zcode).toContain("Start Plan");
    // Same provider ⇒ same wording, with this account's label substituted.
    expect(defaultAppealMessage("someone@example.com", "zcode")).toBe(zcode);
    expect(defaultAppealMessage("someone@example.com", "cb")).not.toBe(zcode);
    expect(defaultAppealMessage("someone@example.com", "cb")).not.toContain("Start Plan");
  });

  test("the device id is stable per token and shaped like a UUID", () => {
    const a = zcodeAppealDeviceId("token-a");
    expect(a).toBe(zcodeAppealDeviceId("token-a"));
    expect(a).not.toBe(zcodeAppealDeviceId("token-b"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});

describe("zcode appeal sender", () => {
  const planTokenCredential = JSON.stringify({ planToken: "plan-token-abc", user: { user_id: "u1" } });

  test("posts a JSON ticket with the plan token and records the ticket id", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = init?.headers as Record<string, string>;
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ code: 0, data: { ticket_id: "ZCT-42" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const outcome = await sendZcodeAppeal({
      credential: planTokenCredential,
      title: "t",
      description: "d",
      contact: "someone@example.com",
      fetcher,
    });

    expect(outcome).toEqual({ state: "appealed", ticketId: "ZCT-42", error: null });
    expect(seenUrl).toBe("https://zcode.z.ai/api/v1/feedback/ticket");
    expect(seenHeaders["authorization"]).toBe("Bearer plan-token-abc");
    // Without this header the server stores an empty device identity.
    expect(seenHeaders["x-device-mid"]).toBe(zcodeAppealDeviceId("plan-token-abc"));
    const content = seenBody["content"] as Record<string, unknown>;
    expect(content["severity"]).toBe("P1-高");
    expect(content["category"]).toBe("bug");
  });

  test("a 200 without a ticket id is an error, not a silent success", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })) as unknown as typeof fetch;
    const outcome = await sendZcodeAppeal({
      credential: planTokenCredential,
      title: "t",
      description: "d",
      contact: "c",
      fetcher,
    });
    expect(outcome.state).toBe("error");
    expect(outcome.ticketId).toBeNull();
  });

  test("an upstream envelope code is surfaced, not swallowed", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ code: 3001, msg: "parameter error" }), {
        status: 200,
      })) as unknown as typeof fetch;
    const outcome = await sendZcodeAppeal({
      credential: planTokenCredential,
      title: "t",
      description: "d",
      contact: "c",
      fetcher,
    });
    expect(outcome.state).toBe("error");
    expect(outcome.error).toContain("3001");
  });

  test("a batch against zcode files tickets and never invokes the buddy sender", async () => {
    const { store, recorded } = recordingStore([
      { id: "a1", label: "one@example.com" },
      { id: "a2", label: "two@example.com" },
    ]);
    const requested: string[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      requested.push(String(url));
      return new Response(JSON.stringify({ code: 0, data: { ticket_id: `ZCT-${requested.length}` } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await runAppealPass({
      deps: {
        store,
        accessResolver: () => ({
          id: "key-1",
          tenantId: "tenant-1",
          scopes: ["dashboard:write"],
          admissionIdentity: "key-1",
        }),
        resolveCredential: async () => planTokenCredential,
        probeAccount: async () => ({ ok: true }),
        recoverAccount: async () => {},
        fetcher,
        now: () => NOW,
      } as never,
      providerId: "zcode",
      limit: 2,
      tenantId: "tenant-1",
      message: "",
      onlyUnappealed: true,
    });

    expect(result.attempted).toBe(2);
    expect(result.succeeded).toBe(2);
    expect(requested.every((url) => url === "https://zcode.z.ai/api/v1/feedback/ticket")).toBe(true);
    expect(recorded.map((entry) => entry.ticketId)).toEqual(["ZCT-1", "ZCT-2"]);
    expect(recorded.every((entry) => entry.feedbackId === null)).toBe(true);
    expect(result.results[0]?.ticketId).toBe("ZCT-1");
  });
});

describe("zcode recheck verdict", () => {
  test("a plan-lane suspension reads as still restricted", async () => {
    const { stillRestricted } = await import("../../../src/console/automation/appeal/service");
    expect(
      stillRestricted({
        ok: false,
        statusCode: 405,
        error:
          "Your account has been suspended for misusing the Start Plan, such as proxying it to non-ZCode clients.",
      }),
    ).toBe(true);
  });

  test("a client-shape refusal is not a verdict on the account", async () => {
    const { stillRestricted } = await import("../../../src/console/automation/appeal/service");
    expect(
      stillRestricted({
        ok: false,
        statusCode: 405,
        error: "This client is not supported. Please use the official ZCode client.",
      }),
    ).toBe(false);
  });

  test("a successful probe is not restricted", async () => {
    const { stillRestricted } = await import("../../../src/console/automation/appeal/service");
    expect(stillRestricted({ ok: true })).toBe(false);
  });
});
