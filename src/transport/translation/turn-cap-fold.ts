import type { CanonicalMessage, CanonicalRequest, ContentPart } from "../canonical-model";

/**
 * Turn-cap folding.
 *
 * Some upstreams cap how many assistant turns a single request may carry. The
 * xingchi gateway is one: a body whose `messages` array holds 100 or more
 * `assistant` entries is rejected outright with
 *
 *   400 当前会话模型已回复 100 轮，达到上限 … This conversation has reached
 *   100 model turns. Run /compact to continue …
 *
 * The cap counts **`assistant` entries**, not exchanges, not tool rounds, and
 * not tokens: an assistant turn with empty content still counts, and a `tool`
 * turn does not. It is stateless — the rejection depends only on the body
 * handed over, so the same 100-turn history is refused forever.
 *
 * That makes it a deadlock rather than a limit. Compaction itself is an
 * ordinary chat request, so once a client reaches 100 turns it can no longer
 * ask the model to summarise the history it needs to shed. Every later turn is
 * refused, `/compact` included, and the conversation is dead for good.
 *
 * The repair is lossless in shape and lossy only in delivery: past assistant
 * turns are folded into the *user* turn that preceded them as a plain-text
 * transcript block. Nothing is dropped, ordering is preserved, the user turn
 * that carried the prompt still carries it, and no `toolCall`/`toolResult`
 * pairing is broken because folded rounds are collapsed to their text form
 * whole — call, result and assistant note together.
 *
 * Only the oldest turns are folded, and only as many as needed to sit one
 * below the cap. The tail of the conversation keeps its native shape so the
 * model still sees real assistant turns, real tool calls and real results
 * where recency matters most.
 */

/** Turns folded into their preceding user turn are rendered with this prefix. */
const FOLD_LABEL = "[earlier assistant turn]";

/**
 * Upstreams that refuse a long history outright, keyed by provider id.
 *
 * Measured, not assumed: each entry comes from driving the live gateway with a
 * synthetic history and reading the refusal. The count is over `assistant`
 * entries in the request body — an empty assistant turn counts, a `tool` turn
 * does not — and the refusal is stateless, so a client that reaches the
 * ceiling can never send the compaction request that would shorten it.
 *
 * A provider absent from this table gets no fold: the request is passed through
 * exactly as the client wrote it.
 */
const GATEWAY_ASSISTANT_TURN_CAP: Readonly<Record<string, number>> = {
  // 99 assistant entries answer; 100 are refused with
  // `当前会话模型已回复 100 轮，达到上限`. Confirmed stateless (same payload,
  // same refusal, and a 99-turn body answers immediately after) and
  // independent of the model id routed through it.
  xingchi: 100,
};

/** Separates folded turns inside the host user message. */
const FOLD_SEPARATOR = "\n\n";

function textOf(content: readonly ContentPart[]): string {
  const parts: string[] = [];
  for (const part of content) {
    if (part.kind === "text") parts.push(part.text);
    else if (part.kind === "toolCall") {
      parts.push(`called ${part.name}(${part.arguments})`);
    } else if (part.kind === "toolResult") {
      const body = typeof part.content === "string" ? part.content : textOf(part.content);
      parts.push(`tool ${part.call_id} -> ${part.is_error ? "error: " : ""}${body}`);
    } else if (part.kind === "reasoning") {
      const summary = part.summary?.trim();
      if (summary) parts.push(`thought: ${summary}`);
    }
  }
  return parts.join("\n").trim();
}

/** A one-message transcript of an assistant turn, safe to append to user text. */
function foldAssistant(message: CanonicalMessage): string {
  const body = textOf(message.content);
  return body ? `${FOLD_LABEL} ${body}` : `${FOLD_LABEL} (no output)`;
}

/**
 * Collapses every `tool` turn that answers `callIds` into the assistant turn
 * that issued it, so a folded round keeps its results.
 */
function absorbToolResults(
  messages: readonly CanonicalMessage[],
  assistantIndex: number,
  callIds: ReadonlySet<string>,
): CanonicalMessage | undefined {
  if (callIds.size === 0) return undefined;
  const absorbed: ContentPart[] = [];
  for (let index = assistantIndex + 1; index < messages.length; index += 1) {
    const next = messages[index] as CanonicalMessage;
    if (next.role !== "tool") break;
    for (const part of next.content) {
      if (part.kind === "toolResult" && callIds.has(part.call_id)) absorbed.push(part);
    }
  }
  if (absorbed.length === 0) return undefined;
  return { role: "assistant", content: absorbed };
}

/** True when the turn can host folded text without losing its own meaning. */
function canHostFold(message: CanonicalMessage): boolean {
  return message.role === "user" && message.content.every((part) => part.kind === "text");
}

/** Appends `lines` to a text-only user turn, keeping every existing part. */
function withFoldedText(message: CanonicalMessage, lines: readonly string[]): CanonicalMessage {
  if (lines.length === 0) return message;
  const appended = lines.join(FOLD_SEPARATOR);
  const content = message.content as readonly { kind: "text"; text: string }[];
  if (content.length === 0) return { ...message, content: [{ kind: "text", text: appended }] };
  const last = content.length - 1;
  return {
    ...message,
    content: content.map((part, index) =>
      index === last ? { kind: "text", text: `${part.text}${FOLD_SEPARATOR}${appended}` } : part,
    ),
  };
}

/**
 * Folds the oldest assistant turns until at most `keepBelow` remain.
 *
 * Returns the input array identity when nothing needs folding, so callers can
 * skip a request rebuild on every turn under the cap.
 */
export function foldAssistantTurns(
  messages: readonly CanonicalMessage[],
  keepBelow: number,
): readonly CanonicalMessage[] {
  let assistantCount = 0;
  for (const message of messages) if (message.role === "assistant") assistantCount += 1;
  if (assistantCount < keepBelow) return messages;

  const toFold = assistantCount - (keepBelow - 1);
  const out: CanonicalMessage[] = [];
  const pending: string[] = [];
  let folded = 0;
  let index = 0;

  while (index < messages.length) {
    const message = messages[index] as CanonicalMessage;
    if (message.role !== "assistant" || folded >= toFold) {
      out.push(message);
      index += 1;
      continue;
    }

    // A folded round takes its tool answers with it: the assistant turn and
    // every `tool` turn that immediately follows are consumed together, so no
    // `toolResult` is left answering a `toolCall` that no longer exists.
    const callIds = new Set(
      message.content
        .filter((part) => part.kind === "toolCall")
        .map((part) => (part as Extract<ContentPart, { kind: "toolCall" }>).call_id),
    );
    const results = absorbToolResults(messages, index, callIds);
    const merged: CanonicalMessage = results
      ? { role: "assistant", content: [...message.content, ...results.content] }
      : message;
    pending.push(foldAssistant(merged));
    folded += 1;
    index += 1;
    while (index < messages.length && (messages[index] as CanonicalMessage).role === "tool") {
      const next = messages[index] as CanonicalMessage;
      const answers = next.content.some(
        (part) => part.kind === "toolResult" && callIds.has(part.call_id),
      );
      if (!answers) break;
      index += 1;
    }
  }

  if (pending.length === 0) return messages;

  // Attach the folded transcript to the nearest earlier user turn; if the
  // history opens with assistant turns, they ride on the first user turn found
  // after them instead. A history with no user turn at all keeps the text on a
  // synthetic leading user turn so nothing is silently lost.
  const hostIndex = out.findIndex((message) => canHostFold(message));
  if (hostIndex >= 0) {
    out[hostIndex] = withFoldedText(out[hostIndex] as CanonicalMessage, pending);
    return out;
  }
  const synthetic: CanonicalMessage = {
    role: "user",
    content: [{ kind: "text", text: pending.join(FOLD_SEPARATOR) }],
  };
  const firstAssistant = out.findIndex((message) => message.role === "assistant");
  const insertAt = firstAssistant >= 0 ? firstAssistant : out.length;
  out.splice(insertAt, 0, synthetic);
  return out;
}

/**
 * Applies the fold for one candidate when the upstream it belongs to caps
 * assistant turns. Providers without a measured cap are returned untouched.
 */
export function withTurnCapFold(
  request: CanonicalRequest,
  providerId: string,
): CanonicalRequest {
  const cap = GATEWAY_ASSISTANT_TURN_CAP[providerId];
  if (cap === undefined) return request;
  const folded = foldAssistantTurns(request.messages, cap);
  if (folded === request.messages) return request;
  return { ...request, messages: folded };
}

/** True when this provider refuses a history at or above an assistant-turn cap. */
export function providerCapsAssistantTurns(providerId: string): boolean {
  return GATEWAY_ASSISTANT_TURN_CAP[providerId] !== undefined;
}
