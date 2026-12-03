import { describe, expect, test } from "bun:test";
import { providerAccounts, providers } from "../../../src/persistence/schema";
import { createProviderProbingServiceForTests } from "../../../src/providers/discovery/probing-service";
import type { ProbeDispatchRequest } from "../../../src/providers/discovery/probe-dispatch";
import {
  PROBE_DEFAULT_REASONING_EFFORT,
  PROBE_MAX_OUTPUT_TOKENS,
  buildProbeCanonicalRequest,
  computeProbeVerdict,
  loadProbePreferences,
} from "../../../src/providers/discovery/probe-phases";
import { encodeWireRequest } from "../../../src/protocol/registry";
import type { CanonicalEvent } from "../../../src/transport/canonical-model";

/**
 * Probe latency is a request-shape property, not a timeout property.
 *
 * The xingchi `responses` reasoning models (`gpt-6.1-sol`, `gpt-6-astra`)
 * answered a probe in ~90-117 s locally and ~91-105 s on the VPS. The request
 * asked for 1024 output tokens at `medium` reasoning effort to answer "what
 * model are you", so the model deliberated until it filled the allowance. These
 * assertions pin the reduced shape so a later edit cannot quietly restore it.
 */

function responsesProbeRequest(modelId: string) {
  return buildProbeCanonicalRequest({
    modelId,
    request: { modelId },
    probeReasoning: { effort: PROBE_DEFAULT_REASONING_EFFORT, summary_mode: "detailed" },
    sourceSurface: "responses",
    wireFamily: "responses",
  });
}

describe("probe request shape stays small", () => {
  test("the canonical probe request caps output at the tiny probe budget", () => {
    const request = responsesProbeRequest("gpt-6.1-sol");
    expect(PROBE_MAX_OUTPUT_TOKENS).toBeLessThanOrEqual(32);
    expect(request.generation_controls.max_tokens).toBe(PROBE_MAX_OUTPUT_TOKENS);
    expect(request.generation_controls.max_output_tokens).toBe(PROBE_MAX_OUTPUT_TOKENS);
    // One turn, one sentence asked for — the probe proves connectivity, it does
    // not commission prose.
    expect(request.messages).toHaveLength(1);
    expect(request.stream).toBe(false);
  });

  test("the outgoing Responses body carries the small budget and the lowest effort", () => {
    // The real wire body is what the vendor bills time on, so assert there and
    // not on the canonical intermediate.
    const body = encodeWireRequest("responses", responsesProbeRequest("gpt-6.1-sol"));
    expect(body["max_output_tokens"]).toBe(PROBE_MAX_OUTPUT_TOKENS);
    const reasoning = body["reasoning"] as Record<string, unknown>;
    // `gpt-6*` has no `minimal` rung, so the encoder clamps to `low` — the
    // cheapest effort the model actually serves.
    expect(reasoning["effort"]).toBe("low");
  });

  test("an explicit caller effort still wins over the probe default", () => {
    const request = buildProbeCanonicalRequest({
      modelId: "gpt-6.1-sol",
      request: { modelId: "gpt-6.1-sol", reasoningEffort: "high" },
      probeReasoning: { effort: "high", summary_mode: "detailed" },
      sourceSurface: "responses",
      wireFamily: "responses",
    });
    const body = encodeWireRequest("responses", request);
    expect((body["reasoning"] as Record<string, unknown>)["effort"]).toBe("high");
  });

  test("an explicit caller output budget still wins over the probe default", () => {
    const request = buildProbeCanonicalRequest({
      modelId: "gpt-6.1-sol",
      request: { modelId: "gpt-6.1-sol", maxOutputTokens: 512 },
      probeReasoning: undefined,
      sourceSurface: "responses",
      wireFamily: "responses",
    });
    expect(request.generation_controls.max_output_tokens).toBe(512);
  });
});

describe("probe preferences default to the cheapest effort", () => {
  test("a settings read failure still yields the minimal effort for a Responses probe", async () => {
    // The catch arm is the one that used to hard-code `medium`; it must not
    // become the slow path again.
    const db = {
      select: () => {
        throw new Error("no settings table");
      },
    };
    const { probeReasoning } = await loadProbePreferences({
      db: db as never,
      tenantId: "tenant-1",
      wireFamily: "responses",
      request: { modelId: "gpt-6.1-sol" },
    });
    expect(probeReasoning?.effort).toBe("minimal");
  });
});

describe("a truncated probe run still proves the model works", () => {
  function verdict(events: readonly CanonicalEvent[], modelId = "gpt-6.1-sol") {
    return computeProbeVerdict({
      events,
      dispatchError: undefined,
      providerId: "xingchi",
      modelId,
      wireFamily: "responses",
      endpointPath: "/v1/responses",
    });
  }

  test("visible text cut off by the probe's own budget is a pass", () => {
    // A chat model that answers in more than 32 tokens is healthy; the cap is
    // the probe's choice, so it must not read as a refusal.
    const result = verdict([
      { type: "content_delta", sequence_number: 1, content: { kind: "text", text: "I am a mod" } },
      { type: "terminal", sequence_number: 2, state: "complete", stop_reason: "length" },
    ]);
    expect(result.ok).toBe(true);
  });

  test("reasoning-only output cut off by the budget is still a pass", () => {
    const result = verdict([
      {
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "reasoning", payload: null, summary: "thinking" },
      },
      { type: "terminal", sequence_number: 2, state: "complete", stop_reason: "length" },
    ]);
    expect(result.ok).toBe(true);
  });

  test("a length-capped run with no output at all is still a failure", () => {
    const result = verdict([
      { type: "terminal", sequence_number: 1, state: "complete", stop_reason: "length" },
    ]);
    expect(result.ok).toBe(false);
  });

  test("an empty 200 without a terminal frame is still a failure", () => {
    expect(verdict([]).ok).toBe(false);
  });
});

describe("the probe dispatcher receives the reduced budget", () => {
  /** Captures what the paid path actually hands to `dispatchProbe`. */
  function captureProbe() {
    const calls: ProbeDispatchRequest[] = [];
    const db = {
      select: (_columns?: unknown) => ({
        from: (table: unknown) => ({
          where: (_condition?: unknown) => {
            const rows =
              table === providers
                ? [{ requiresAccount: false, compatibilityProfile: null, baseUrl: null }]
                : table === providerAccounts
                  ? []
                  : [];
            return Object.assign(Promise.resolve(rows), {
              limit: async (_n?: number) => rows,
            });
          },
        }),
      }),
      update: (_table: unknown) => ({
        set: (_values: unknown) => ({ where: async (_condition?: unknown) => [] }),
      }),
      insert: (_table: unknown) => ({ values: async (_values: unknown) => [] }),
      delete: (_table: unknown) => ({ where: async () => [] }),
    };
    const probing = createProviderProbingServiceForTests({
      db: db as never,
      outboundFetchFor: () => ({
        fetch: (async () =>
          new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      }),
      dispatchProbe: async (input: ProbeDispatchRequest) => {
        calls.push(input);
        return {
          events: [
            { type: "content_delta", sequence_number: 1, content: { kind: "text", text: "pong" } },
            { type: "terminal", sequence_number: 2, state: "complete", stop_reason: "stop" },
          ],
          ttfbMs: 12,
          networkPoolId: undefined,
          reachedUpstream: true,
          exitsTried: 1,
          error: undefined,
        };
      },
    });
    return { probing, calls };
  }

  test("the xingchi-shaped probe dispatches 32 tokens at the lowest effort", async () => {
    const { probing, calls } = captureProbe();
    const result = await probing.probeModel("tenant-1", "opencodeft", {
      modelId: "gpt-6.1-sol",
      wireFamily: "responses",
      route: "/v1/responses",
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const request = calls[0]!.canonicalRequest;
    expect(request.generation_controls.max_output_tokens).toBe(PROBE_MAX_OUTPUT_TOKENS);
    expect(request.generation_controls.max_tokens).toBe(PROBE_MAX_OUTPUT_TOKENS);
    const body = encodeWireRequest("responses", request);
    expect(body["max_output_tokens"]).toBe(PROBE_MAX_OUTPUT_TOKENS);
    expect((body["reasoning"] as Record<string, unknown>)["effort"]).toBe("low");
  });
});
