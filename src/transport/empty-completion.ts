/**
 * Empty-completion guard: an upstream 200 that decodes to a `completed`
 * terminal carrying nothing the client can act on.
 *
 * Measured shape (xingchi `/v1/responses`): HTTP 200, `status: "completed"`,
 * `usage.output_tokens: 1`, and one assistant message whose only `output_text`
 * is `""` — no text, no tool call. The gateway relayed it faithfully, so the
 * client saw a clean stop with an empty body, retried three times, and gave up
 * with "Assistant returned an empty stop after retry cap". The trigger is
 * content-shaped on the vendor side and cannot be fixed by reshaping the
 * request, so the only correct answer is to stop calling it a completion.
 *
 * This module owns the *rule*, not the wire: decoders stay pure wire→events
 * (a decoder test that asserts an empty body still yields a `completed`
 * terminal keeps working), and the dispatch paths that decide success vs
 * error call in here.
 *
 * ── RULE TABLE ──────────────────────────────────────────────────────────────
 *
 * An emitted event is USABLE when the client can act on it:
 *
 *   content_delta  text, non-whitespace ................. usable
 *   content_delta  refusal, non-empty ................... usable
 *   content_delta  reasoning, non-empty `summary` ....... usable  (see below)
 *   content_delta  reasoning, non-empty string `payload`  usable
 *   content_delta  reasoning, only `encrypted_content` .. NOT usable
 *   content_delta  image / file / document / audio ...... usable
 *   content_delta  extension ............................ NOT usable
 *   tool_call_delta with a name or non-empty arguments .. usable
 *   tool_result ........................................ NOT usable
 *   embedding .......................................... usable (own surface)
 *   response_start / usage / keepalive / error .......... NOT usable
 *
 * Reasoning-summary decision, stated explicitly: a `summary` string is the
 * readable form of the model's reasoning and the Responses surface renders it
 * in the thinking pane, so it counts as usable output. Encrypted reasoning
 * alone does not: it is an opaque replay blob the client cannot show or use,
 * and a turn whose entire assistant output is one is an empty stop from the
 * reader's side (xAI always pairs it with text, so this only fires when the
 * text is genuinely missing).
 *
 * The guard fires ONLY when all of these hold:
 *   - the surface produces assistant output (not `embeddings`);
 *   - the terminal is `complete` (a failed/aborted terminal already errors);
 *   - no usable event was emitted;
 *   - the stop reason is not one of the already-handled "stopped without
 *     producing text" cases: `length` (truncation), `content_filter`,
 *     `error`, `cancelled`. A `finish_reason: "length"` turn with zero text
 *     is a truncation the surface already reports as such; turning it into
 *     an upstream fault would retry a request that legitimately ran out of
 *     room.
 */
import type { CanonicalEvent, CanonicalTerminalEvent, SourceSurface } from "./canonical-model";
import { GatewayError } from "./gateway-error";

/** Stable code for "upstream said completed and handed back nothing". */
export const EMPTY_COMPLETION_CODE = "upstream_empty_completion";

/** Stop reasons that already explain an empty body and must not be reclassified. */
const EXEMPT_STOP_REASONS: Readonly<Record<string, true>> = {
  length: true,
  content_filter: true,
  error: true,
  cancelled: true,
};

function nonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * True when one canonical event carries output a client can act on.
 *
 * Keep this in lockstep with the rule table in the module doc: it is the only
 * place the "is this usable" question is answered, for both the streaming and
 * the buffered path.
 */
export function isUsableAssistantOutput(event: CanonicalEvent): boolean {
  switch (event.type) {
    case "content_delta": {
      const part = event.content;
      switch (part.kind) {
        case "text":
        case "refusal":
          return nonEmptyString(part.text);
        case "reasoning":
          // Readable reasoning: a summary string (Responses summary blocks) or
          // a string payload (Chat `reasoning_content`). An opaque payload with
          // only encrypted content is a replay blob, not output.
          return nonEmptyString(part.summary) || nonEmptyString(part.payload);
        case "image":
        case "file":
        case "document":
        case "audio":
          return true;
        case "extension":
          return false;
        default:
          return false;
      }
    }
    case "tool_call_delta":
      return nonEmptyString(event.name) || nonEmptyString(event.arguments_delta);
    case "embedding":
      return true;
    default:
      return false;
  }
}

/** True when any event in the decoded response is usable assistant output. */
export function hasUsableAssistantOutput(events: readonly CanonicalEvent[]): boolean {
  return events.some(isUsableAssistantOutput);
}

export interface EmptyCompletionContext {
  /** Client-facing surface; `embeddings` is never an empty completion. */
  readonly surface: SourceSurface;
  /** Whether a usable event was already emitted (stream) or decoded (buffer). */
  readonly usable: boolean;
  /**
   * The upstream's own identifier for this generation: the `x-request-id`
   * family when the adapter has the headers, else the body's `id`
   * (`resp_…` / `chatcmpl-…`), which the decoder carries on the terminal.
   */
  readonly upstreamRequestId?: string | undefined;
  /** `usage.output_tokens` from the upstream body, for the "1 token" tell. */
  readonly outputTokens?: number | undefined;
  /** Provider-native stop string (`completed`, `stop`, …) for diagnostics. */
  readonly providerStopReason?: string | undefined;
}

/**
 * The typed failure for one empty completion, or `undefined` when the terminal
 * is a legitimate completion.
 */
export function emptyCompletionFailure(
  terminal: CanonicalTerminalEvent,
  context: EmptyCompletionContext,
): GatewayError | undefined {
  if (context.surface === "embeddings") return undefined;
  if (terminal.state !== "complete") return undefined;
  if (context.usable) return undefined;
  if (terminal.stop_reason !== undefined && EXEMPT_STOP_REASONS[terminal.stop_reason] === true)
    return undefined;
  return new GatewayError(
    EMPTY_COMPLETION_CODE,
    502,
    "upstream completed with no usable output",
    {
      upstreamStatus: 200,
      ...(context.upstreamRequestId === undefined
        ? {}
        : { upstreamRequestId: context.upstreamRequestId }),
      ...(context.outputTokens === undefined ? {} : { outputTokens: context.outputTokens }),
      ...(context.providerStopReason === undefined
        ? {}
        : { providerStopReason: context.providerStopReason }),
    },
    "upstream",
  );
}

/**
 * Guard for a decoded non-streaming response: throws when the batch is an
 * empty completion, returns otherwise.
 *
 * The upstream request id, output-token count and provider stop string are
 * read off the terminal the decoder already emitted, so a caller only has to
 * name the surface. `raw` stays with the provider-capture path: the upstream
 * body is stored in `telemetry_payloads.provider_response_body` for the
 * terminal attempt, which is where an operator reads it, and no part of it is
 * copied into the client-facing error envelope.
 */
export function assertUsableCompletion(
  events: readonly CanonicalEvent[],
  context: { readonly surface: SourceSurface },
): void {
  const terminal = events.find(
    (event): event is CanonicalTerminalEvent => event.type === "terminal",
  );
  if (terminal === undefined) return;
  const failure = emptyCompletionFailure(terminal, {
    surface: context.surface,
    usable: hasUsableAssistantOutput(events),
    upstreamRequestId: terminal.response_id ?? terminal.event_id,
    outputTokens: terminal.usage?.output_tokens,
    providerStopReason: terminal.provider_stop_reason,
  });
  if (failure !== undefined) throw failure;
}
