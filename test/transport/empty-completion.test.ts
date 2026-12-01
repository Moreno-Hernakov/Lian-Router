import { describe, expect, test } from "bun:test";
import {
  assertUsableCompletion,
  emptyCompletionFailure,
  hasUsableAssistantOutput,
  isUsableAssistantOutput,
} from "../../src/transport/empty-completion";
import { GatewayError } from "../../src/transport/gateway-error";
import { classifyUpstreamFailure, isRetryableFailure } from "../../src/transport/failure-policy";
import type {
  CanonicalEvent,
  CanonicalTerminalEvent,
  SourceSurface,
} from "../../src/transport/canonical-model";
import { parseChatResponseToEvents } from "../../src/protocol/response/chat";
import { parseResponsesResponseToEvents } from "../../src/protocol/response/responses";

/**
 * The measured upstream shape these rules exist for:
 *
 *   HTTP 200, status "completed", usage.output_tokens 1,
 *   output: [{ type: "message", content: [{ type: "output_text", text: "" }] }]
 *
 * Decoded, that is one `content_delta` carrying an empty string and a
 * `complete` terminal — nothing a client can act on. The guard turns exactly
 * that into `upstream_empty_completion`, and must leave every legitimate
 * "no answer text" turn alone: a tool call, reasoning with a summary, a
 * truncated (`length`) turn, and an embeddings batch.
 */

function terminal(overrides: Partial<CanonicalTerminalEvent> = {}): CanonicalTerminalEvent {
  return {
    type: "terminal",
    sequence_number: 9,
    state: "complete",
    response_id: "resp_xingchi_1",
    usage: {
      input_tokens: 42,
      cached_input_tokens: 0,
      cache_write_tokens: 0,
      uncached_input_tokens: 42,
      output_tokens: 1,
      reasoning_tokens: 0,
      estimated_cost: 0,
    },
    ...overrides,
  };
}

function textEvent(text: string): CanonicalEvent {
  return { type: "content_delta", sequence_number: 1, content: { kind: "text", text } };
}

function request(surface: SourceSurface = "responses") {
  return { model: "test-model", source_surface: surface } as never;
}

describe("empty-completion guard — rule table", () => {
  test("empty output_text is not usable; whitespace is not usable", () => {
    expect(isUsableAssistantOutput(textEvent(""))).toBe(false);
    expect(isUsableAssistantOutput(textEvent("   \n\t "))).toBe(false);
    expect(isUsableAssistantOutput(textEvent("hello"))).toBe(true);
  });

  test("a tool call is usable even with no text", () => {
    expect(
      isUsableAssistantOutput({
        type: "tool_call_delta",
        sequence_number: 2,
        call_id: "call_1",
        name: "printf",
        arguments_delta: '{"text":"407"}',
      }),
    ).toBe(true);
  });

  test("a tool call with a name but no arguments is still usable", () => {
    expect(
      isUsableAssistantOutput({
        type: "tool_call_delta",
        sequence_number: 2,
        call_id: "call_1",
        name: "now",
      }),
    ).toBe(true);
  });

  test("reasoning with a readable summary is usable; encrypted-only reasoning is not", () => {
    expect(
      isUsableAssistantOutput({
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "reasoning", payload: null, summary: "checked the ledger" },
      }),
    ).toBe(true);
    expect(
      isUsableAssistantOutput({
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "reasoning", payload: "thinking", summary: "  " },
      }),
    ).toBe(true);
    expect(
      isUsableAssistantOutput({
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "reasoning", payload: null, encrypted_content: "enc-blob" },
      }),
    ).toBe(false);
  });

  test("refusal text is usable; extension payloads and tool results are not", () => {
    expect(
      isUsableAssistantOutput({
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "refusal", text: "I won't do that." },
      }),
    ).toBe(true);
    expect(
      isUsableAssistantOutput({
        type: "content_delta",
        sequence_number: 1,
        content: { kind: "extension", name: "responses:response.in_progress", payload: {} },
      }),
    ).toBe(false);
    expect(
      isUsableAssistantOutput({
        type: "tool_result",
        sequence_number: 2,
        call_id: "call_1",
        content: [{ kind: "text", text: "ok" }],
      }),
    ).toBe(false);
  });
});

describe("empty-completion guard — the failure", () => {
  test("completed with nothing usable raises upstream_empty_completion", () => {
    const failure = emptyCompletionFailure(terminal(), {
      surface: "responses",
      usable: false,
      upstreamRequestId: "resp_xingchi_1",
      outputTokens: 1,
      providerStopReason: "completed",
    });
    expect(failure).toBeInstanceOf(GatewayError);
    expect(failure).toMatchObject({
      code: "upstream_empty_completion",
      status: 502,
      origin: "upstream",
      details: {
        upstreamStatus: 200,
        upstreamRequestId: "resp_xingchi_1",
        outputTokens: 1,
        providerStopReason: "completed",
      },
    });
  });

  test("the code is retryable so the router fails over instead of surfacing it", () => {
    const failure = emptyCompletionFailure(terminal(), { surface: "chat", usable: false });
    expect(failure).toBeDefined();
    expect(isRetryableFailure(failure)).toBe(true);
    expect(classifyUpstreamFailure(failure)).toMatchObject({
      retryable: true,
      category: "upstream_empty_completion",
      origin: "upstream",
    });
  });

  test("a usable turn never raises", () => {
    expect(
      emptyCompletionFailure(terminal(), { surface: "responses", usable: true }),
    ).toBeUndefined();
  });

  test("a truncated (length) turn with no text keeps its own handling", () => {
    expect(
      emptyCompletionFailure(terminal({ stop_reason: "length" }), {
        surface: "responses",
        usable: false,
      }),
    ).toBeUndefined();
  });

  test("a content-filtered turn with no text keeps its own handling", () => {
    expect(
      emptyCompletionFailure(terminal({ stop_reason: "content_filter" }), {
        surface: "chat",
        usable: false,
      }),
    ).toBeUndefined();
  });

  test("a failed or aborted terminal is not reclassified", () => {
    expect(
      emptyCompletionFailure(terminal({ state: "failed" }), { surface: "chat", usable: false }),
    ).toBeUndefined();
    expect(
      emptyCompletionFailure(terminal({ state: "aborted" }), { surface: "chat", usable: false }),
    ).toBeUndefined();
  });

  test("embeddings never carry assistant output and are never empty completions", () => {
    expect(
      emptyCompletionFailure(terminal({ stop_reason: "stop" }), {
        surface: "embeddings",
        usable: false,
      }),
    ).toBeUndefined();
  });
});

describe("empty-completion guard — decoded upstream bodies", () => {
  test("the xingchi body (200, completed, output_tokens 1, empty output_text) is rejected", () => {
    const events = parseResponsesResponseToEvents(
      {
        id: "resp_xingchi_1",
        status: "completed",
        model: "gpt-5",
        usage: { input_tokens: 42, output_tokens: 1 },
        output: [
          { type: "message", id: "msg_1", content: [{ type: "output_text", text: "" }] },
        ],
      },
      request(),
    );
    expect(hasUsableAssistantOutput(events)).toBe(false);
    expect(() => assertUsableCompletion(events, { surface: "responses" })).toThrow(
      /no usable output/,
    );
    try {
      assertUsableCompletion(events, { surface: "responses" });
    } catch (error) {
      expect(error).toBeInstanceOf(GatewayError);
      expect((error as GatewayError).code).toBe("upstream_empty_completion");
      expect((error as GatewayError).details).toMatchObject({
        upstreamRequestId: "resp_xingchi_1",
        outputTokens: 1,
      });
    }
  });

  test("an empty Responses output array is rejected", () => {
    const events = parseResponsesResponseToEvents(
      { id: "resp_empty", status: "completed", output: [] },
      request(),
    );
    expect(() => assertUsableCompletion(events, { surface: "responses" })).toThrow(
      /no usable output/,
    );
  });

  test("a tool-call-only Responses body is a valid completion", () => {
    const events = parseResponsesResponseToEvents(
      {
        id: "resp_tool",
        status: "completed",
        output: [
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_a",
            name: "printf",
            arguments: '{"text":"407"}',
          },
        ],
      },
      request(),
    );
    expect(hasUsableAssistantOutput(events)).toBe(true);
    expect(() => assertUsableCompletion(events, { surface: "responses" })).not.toThrow();
  });

  test("a Responses body with reasoning summary only is a valid completion", () => {
    const events = parseResponsesResponseToEvents(
      {
        id: "resp_reasoning",
        status: "completed",
        output: [{ type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "step one" }] }],
      },
      request(),
    );
    expect(hasUsableAssistantOutput(events)).toBe(true);
    expect(() => assertUsableCompletion(events, { surface: "responses" })).not.toThrow();
  });

  test("a Responses body with reasoning plus text is a valid completion", () => {
    const events = parseResponsesResponseToEvents(
      {
        id: "resp_both",
        status: "completed",
        output: [
          { type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "step one" }] },
          { type: "message", id: "msg_1", content: [{ type: "output_text", text: "the answer" }] },
        ],
      },
      request(),
    );
    expect(() => assertUsableCompletion(events, { surface: "responses" })).not.toThrow();
  });

  test("a Responses body that stopped on length with no text is left alone", () => {
    const events = parseResponsesResponseToEvents(
      { id: "resp_len", status: "incomplete", output: [] },
      request(),
    );
    expect(() => assertUsableCompletion(events, { surface: "responses" })).not.toThrow();
  });

  test("a chat body with an empty assistant message is rejected", () => {
    const events = parseChatResponseToEvents(
      {
        id: "chatcmpl_empty",
        choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }],
      },
      request("chat"),
    );
    expect(() => assertUsableCompletion(events, { surface: "chat" })).toThrow(/no usable output/);
  });

  test("a chat body carrying tool_calls and no text is a valid completion", () => {
    const events = parseChatResponseToEvents(
      {
        id: "chatcmpl_tool",
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "call_a", type: "function", function: { name: "printf", arguments: "{}" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
      request("chat"),
    );
    expect(() => assertUsableCompletion(events, { surface: "chat" })).not.toThrow();
  });

  test("a chat body that stopped on length with empty content is left alone", () => {
    const events = parseChatResponseToEvents(
      {
        id: "chatcmpl_len",
        choices: [{ message: { role: "assistant", content: "" }, finish_reason: "length" }],
      },
      request("chat"),
    );
    expect(() => assertUsableCompletion(events, { surface: "chat" })).not.toThrow();
  });

  test("a chat body with text is a valid completion", () => {
    const events = parseChatResponseToEvents(
      { id: "chatcmpl_ok", choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }] },
      request("chat"),
    );
    expect(() => assertUsableCompletion(events, { surface: "chat" })).not.toThrow();
  });
});
