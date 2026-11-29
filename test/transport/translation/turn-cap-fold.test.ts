import { describe, expect, test } from "bun:test";
import {
  foldAssistantTurns,
  providerCapsAssistantTurns,
  withTurnCapFold,
} from "../../../src/transport/translation/turn-cap-fold";
import type { CanonicalMessage, CanonicalRequest } from "../../../src/transport/canonical-model";

function user(text: string): CanonicalMessage {
  return { role: "user", content: [{ kind: "text", text }] };
}

function assistant(text: string): CanonicalMessage {
  return { role: "assistant", content: [{ kind: "text", text }] };
}

function assistantCalling(callId: string): CanonicalMessage {
  return {
    role: "assistant",
    content: [
      { kind: "toolCall", call_id: callId, name: "noop", arguments: "{}", index: 0 },
    ],
  };
}

function toolResult(callId: string, content: string): CanonicalMessage {
  return { role: "tool", content: [{ kind: "toolResult", call_id: callId, content }] };
}

/** `turns` assistant turns, each preceded by its own user prompt. */
function history(turns: number): CanonicalMessage[] {
  const messages: CanonicalMessage[] = [{ role: "system", content: [{ kind: "text", text: "sys" }] }];
  for (let index = 0; index < turns; index += 1) {
    messages.push(user(`prompt ${index}`));
    messages.push(assistant(`answer ${index}`));
  }
  messages.push(user("final"));
  return messages;
}

function assistantCount(messages: readonly CanonicalMessage[]): number {
  return messages.filter((message) => message.role === "assistant").length;
}

function textOf(message: CanonicalMessage): string {
  return message.content
    .filter((part) => part.kind === "text")
    .map((part) => (part as Extract<typeof part, { kind: "text" }>).text)
    .join("\n");
}

describe("foldAssistantTurns", () => {
  test("returns the same array when the history is already under the cap", () => {
    const messages = history(99);
    expect(foldAssistantTurns(messages, 100)).toBe(messages);
  });

  test("folds the oldest turns until one below the cap remains", () => {
    const folded = foldAssistantTurns(history(100), 100);
    expect(assistantCount(folded)).toBe(99);
  });

  test("keeps the newest turns native and the folded text on a user turn", () => {
    const folded = foldAssistantTurns(history(100), 100);
    const roles = folded.map((message) => message.role);
    expect(roles.at(-1)).toBe("user");
    expect(roles.at(-2)).toBe("assistant");
    expect(textOf(folded.at(-2) as CanonicalMessage)).toBe("answer 99");
    // The folded transcript is reachable as plain text, not dropped.
    const joined = folded.map(textOf).join("\n");
    expect(joined).toContain("answer 0");
    expect(joined).toContain("[earlier assistant turn]");
  });

  test("does not fold a tool round without its results", () => {
    const messages: CanonicalMessage[] = [{ role: "system", content: [{ kind: "text", text: "sys" }] }];
    messages.push(user("run it"));
    messages.push(assistantCalling("c0"));
    messages.push(toolResult("c0", "42"));
    for (let index = 1; index < 100; index += 1) {
      messages.push(user(`prompt ${index}`));
      messages.push(assistant(`answer ${index}`));
    }
    messages.push(user("final"));

    const folded = foldAssistantTurns(messages, 100);
    expect(assistantCount(folded)).toBe(99);
    // The call and its result both survive as text: no dangling `tool` turn.
    expect(folded.some((message) => message.role === "tool")).toBe(false);
    const joined = folded.map(textOf).join("\n");
    expect(joined).toContain("noop");
    expect(joined).toContain("42");
  });

  test("folds every turn when the cap is far below the history", () => {
    const folded = foldAssistantTurns(history(100), 3);
    expect(assistantCount(folded)).toBe(2);
  });

  test("hosts folded text on a synthetic user turn when the history has no user turn", () => {
    const messages: CanonicalMessage[] = [assistant("orphan a"), assistant("orphan b")];
    const folded = foldAssistantTurns(messages, 2);
    expect(assistantCount(folded)).toBe(1);
    expect(folded[0]?.role).toBe("user");
    expect(textOf(folded[0] as CanonicalMessage)).toContain("orphan a");
  });

  test("counts an assistant turn with no content toward the cap", () => {
    const messages: CanonicalMessage[] = [{ role: "system", content: [{ kind: "text", text: "sys" }] }];
    for (let index = 0; index < 99; index += 1) {
      messages.push(user(`prompt ${index}`));
      messages.push(assistant(`answer ${index}`));
    }
    messages.push(user("silent"));
    messages.push({ role: "assistant", content: [] });
    messages.push(user("final"));

    // 99 answers + 1 empty turn = 100, so the cap is already reached even
    // though the newest turn said nothing at all.
    const folded = foldAssistantTurns(messages, 100);
    expect(folded).not.toBe(messages);
    expect(assistantCount(folded)).toBe(99);
    expect(folded.map(textOf).join("\n")).toContain("answer 0");
  });
});

describe("withTurnCapFold", () => {
  const request: CanonicalRequest = {
    model: "xingchi/gpt-6.1-sol",
    messages: history(100),
    stream: false,
    source_surface: "chat",
    generation_controls: {},
  } as unknown as CanonicalRequest;

  test("leaves a provider without a measured cap untouched", () => {
    expect(withTurnCapFold(request, "muse2api")).toBe(request);
  });

  test("folds for a capped provider", () => {
    const folded = withTurnCapFold(request, "xingchi");
    expect(folded).not.toBe(request);
    expect(assistantCount(folded.messages)).toBe(99);
  });

  test("reports which providers are capped", () => {
    expect(providerCapsAssistantTurns("xingchi")).toBe(true);
    expect(providerCapsAssistantTurns("openai")).toBe(false);
  });
});
