import { describe, expect, test } from "bun:test";
import {
  AntigravityAdapter,
  antigravityThinkingBudget,
  signedAntigravitySessionId,
} from "../../../../src/providers/integrations/antigravity/antigravity";
import type { CanonicalRequest } from "../../../../src/transport/canonical-model";
import type { ProviderDispatchContext, ProviderDispatchTarget } from "../../../../src/providers/provider-registry";

const encoder = new TextEncoder();

const RESPONSE_BODY = {
  candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }],
  responseId: "resp-execution-1",
  usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
};

function mockFetch(captured: Record<string, unknown>[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (typeof init?.body === "string" && url.includes(":generateContent")) {
      captured.push(JSON.parse(init.body) as Record<string, unknown>);
    }
    // Project lookup and version discovery share the mock: answer with an
    // empty project body (best-effort path tolerates the miss).
    if (!url.includes(":generateContent")) {
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify(RESPONSE_BODY), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

function request(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
  return {
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: [{ kind: "text", text: "hello" }] }],
    generation_controls: {},
    stream: false,
    source_surface: "chat",
    conversation: { conversation_id: "conv-1" },
    ...overrides,
  } as CanonicalRequest;
}

function candidate(): ProviderDispatchTarget {
  return {
    provider_id: "antigravity",
    model_id: "claude-sonnet-4-6",
    wire_family: "chat",
    endpoint_path: "/v1internal:generateContent",
    capabilities: {},
  } as ProviderDispatchTarget;
}

function context(): ProviderDispatchContext {
  return {
    credential: {
      provider_id: "antigravity",
      credential_kind: "oauth",
      secret: encoder.encode("token"),
    },
    deadline: Date.now() + 10_000,
    abort_signal: new AbortController().signal,
  } as ProviderDispatchContext;
}

async function collect(events: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function envelopeOf(captured: Record<string, unknown>[]): Record<string, unknown> {
  return captured.at(-1) as Record<string, unknown>;
}

function requestOf(payload: Record<string, unknown>): Record<string, unknown> {
  return payload["request"] as Record<string, unknown>;
}

describe("antigravity session stickiness", () => {
  test("Hydrogen dispatch encodes live deployment IDs without effort suffixes", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    const variants: readonly (readonly [string, string])[] = [
      ["gemini-4-hydrogen", "gemini-4-hydrogen-high"],
      ...["low", "medium", "high", "xhigh", "tiered-high", "tiered-xhigh", "sonar"].map(
        (effort): readonly [string, string] => [`gemini-4-hydrogen-${effort}`, `gemini-4-hydrogen-${effort}`],
      ),
    ];
    for (const [modelId, wireId] of variants) {
      const events = await collect(adapter.dispatch(
        request({ model: modelId }),
        { ...candidate(), model_id: modelId },
        context(),
      ));
      expect(events.at(-1)).toMatchObject({ state: "complete" });
      const envelope = envelopeOf(captured);
      expect(envelope["model"]).toBe(wireId);
      const expectedOutput = wireId.endsWith("sonar") ? 65_536 : 262_144;
      expect(requestOf(envelope)["generationConfig"]).toMatchObject({ maxOutputTokens: expectedOutput });
    }
    expect(captured).toHaveLength(variants.length);
  });

  test("consecutive turns share ids and increment the step", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(adapter.dispatch(request(), candidate(), context()));
    await collect(adapter.dispatch(request(), candidate(), context()));
    expect(captured).toHaveLength(2);
    const first = envelopeOf(captured.slice(0, 1));
    const second = envelopeOf(captured.slice(1));
    const firstRequest = requestOf(first);
    const secondRequest = requestOf(second);
    expect(secondRequest["sessionId"]).toBe(firstRequest["sessionId"]);
    expect(second["requestId"]).not.toBe(first["requestId"]);
    // agent/{agentId}/{ts}/{trajectoryId}/{step}: step 2 then 3.
    expect(String(second["requestId"]).endsWith("/3")).toBe(true);
    expect(String(first["requestId"]).endsWith("/2")).toBe(true);
    const firstLabels = firstRequest["labels"] as Record<string, string>;
    const secondLabels = secondRequest["labels"] as Record<string, string>;
    expect(secondLabels["trajectory_id"]).toBe(firstLabels["trajectory_id"]);
    expect(firstLabels["last_step_index"]).toBe("1");
    expect(secondLabels["last_step_index"]).toBe("2");
    // Second turn echoes the first turn's execution id.
    expect(secondLabels["last_execution_id"]).toBe("resp-execution-1");
    expect(firstLabels["last_execution_id"]).toBeUndefined();
  });

  test("different conversations get different sessions", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(
      adapter.dispatch(request({ conversation: { conversation_id: "conv-a" } }), candidate(), context()),
    );
    await collect(
      adapter.dispatch(request({ conversation: { conversation_id: "conv-b" } }), candidate(), context()),
    );
    const ids = captured.map((payload) => requestOf(payload)["sessionId"]);
    expect(ids[0]).not.toBe(ids[1]);
  });

  test("session id is a negative signed decimal (captured shape)", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(adapter.dispatch(request(), candidate(), context()));
    expect(String(requestOf(envelopeOf(captured))["sessionId"])).toMatch(/^-\d+$/);
  });

  test("claude models get thinking budget, VALIDATED tool config, and identity", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(adapter.dispatch(request(), candidate(), context()));
    const req = requestOf(envelopeOf(captured));
    const generationConfig = req["generationConfig"] as Record<string, unknown>;
    expect(generationConfig["thinkingConfig"]).toEqual({ includeThoughts: true, thinkingBudget: 10_000 });
    expect(req["toolConfig"]).toEqual({ functionCallingConfig: { mode: "VALIDATED" } });
    // Identity rides the dedicated systemInstruction field, never a fake
    // user turn in contents.
    const systemInstruction = req["systemInstruction"] as Record<string, unknown>;
    const instructionParts = systemInstruction["parts"] as Array<Record<string, unknown>>;
    expect(String(instructionParts[0]?.["text"] ?? "").startsWith("You are Antigravity")).toBe(true);
    const contents = req["contents"] as Array<Record<string, unknown>>;
    const hasFakeUserTurn = contents.some(
      (content) =>
        content["role"] === "user" &&
        Array.isArray(content["parts"]) &&
        (content["parts"] as Array<Record<string, unknown>>).some(
          (part) => typeof part["text"] === "string" && (part["text"] as string).startsWith("You are Antigravity"),
        ),
    );
    expect(hasFakeUserTurn).toBe(false);
  });

  test("native web search is explicit and a same-named client function stays a function", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(adapter.dispatch(
      request({ tools: [{ name: "web_search", tool_type: "web_search", jsonSchema: {} }] }),
      candidate(), context(),
    ));
    const nativeTools = requestOf(envelopeOf(captured))["tools"] as Array<Record<string, unknown>>;
    expect(nativeTools.some((tool) => "googleSearch" in tool)).toBe(true);

    captured.length = 0;
    await collect(adapter.dispatch(
      request({ tools: [{ name: "web_search", tool_type: "function", jsonSchema: { type: "object" } }] }),
      candidate(), context(),
    ));
    const functionTools = requestOf(envelopeOf(captured))["tools"] as Array<Record<string, unknown>>;
    expect(functionTools.some((tool) => "googleSearch" in tool)).toBe(false);
    expect(functionTools[0]?.["functionDeclarations"]).toMatchObject([{ name: "web_search" }]);
  });

  test("bare RESOURCE_EXHAUSTED retries once with system text intact in the first user turn", async () => {
    const captured: Record<string, unknown>[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes(":generateContent")) return new Response("{}");
      captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return captured.length === 1
        ? new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota)." } }), { status: 429 })
        : new Response(JSON.stringify(RESPONSE_BODY));
    }) as typeof fetch;
    const original = request({ system: [{ kind: "text", text: "Preserve this exact instruction." }] });
    const events = await collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(original, candidate(), context()));
    expect(events.at(-1)).toMatchObject({ state: "complete" });
    expect(captured).toHaveLength(2);
    const first = requestOf(captured[0]!);
    const retry = requestOf(captured[1]!);
    expect(retry["systemInstruction"]).toBeUndefined();
    const instruction = first["systemInstruction"];
    if (!instruction || typeof instruction !== "object" || !("parts" in instruction) || !Array.isArray(instruction.parts)) throw new Error("Missing system parts");
    const contents = retry["contents"] as Array<{ role: string; parts: unknown[] }>;
    expect(contents[0]?.role).toBe("user");
    expect(contents[0]?.parts.slice(0, instruction.parts.length)).toEqual(instruction.parts);
    expect(contents[0]?.parts.at(-1)).toEqual({ text: "hello" });
    expect(original.system).toEqual([{ kind: "text", text: "Preserve this exact instruction." }]);
  });

  test("a repeated bare RESOURCE_EXHAUSTED stops after one retry as request-scoped 400", async () => {
    let calls = 0;
    const fetcher = (async (input: RequestInfo | URL) => {
      if (!String(input).includes(":generateContent")) return new Response("{}");
      calls++;
      return new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota)." } }), { status: 429 });
    }) as typeof fetch;
    await expect(collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(
      request({ system: [{ kind: "text", text: "Exact system" }] }), candidate(), context(),
    ))).rejects.toMatchObject({ code: "invalid_request", status: 400, origin: "upstream", details: { scope: "request" } });
    expect(calls).toBe(2);
  });

  test.each([false, true])("sandbox bare exhaustion retries the same payload compatibly (stream=%s)", async (stream) => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("GenerateContent") && !url.includes(":generateContent")) return new Response("{}");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ url, body });
      if (calls.length === 1) return new Response(JSON.stringify({ error: { code: 503, message: "busy", status: "UNAVAILABLE" } }), { status: 503 });
      if (requestOf(body)["systemInstruction"]) return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota)." } }), { status: 429 });
      return stream
        ? new Response(`data: ${JSON.stringify(RESPONSE_BODY)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
        : new Response(JSON.stringify(RESPONSE_BODY));
    }) as typeof fetch;
    const events = await collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(
      request({ stream, system: [{ kind: "text", text: "Exact instruction" }] }), candidate(), context(),
    ));
    expect(events.at(-1)).toMatchObject({ state: "complete" });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.url).toBe(calls[1]?.url);
    expect(calls[2]?.url).toContain("sandbox.googleapis.com");
    const contents = requestOf(calls[2]!.body)["contents"] as Array<{ parts: unknown[] }>;
    expect(contents[0]?.parts).toContainEqual({ text: "Exact instruction" });
  });

  test("mixed native search and client functions dispatch with server-side tool invocations enabled", async () => {
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes(":generateContent")) return new Response("{}");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const config = requestOf(body)["toolConfig"] as Record<string, unknown> | undefined;
      return config?.["includeServerSideToolInvocations"] === true
        ? new Response(JSON.stringify(RESPONSE_BODY))
        : new Response(JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", message: "Please enable tool_config.include_server_side_tool_invocations to use Built-in tools with Function calling." } }), { status: 400 });
    }) as typeof fetch;
    const events = await collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(
      request({ tools: [
        { name: "web_search", tool_type: "web_search", jsonSchema: {} },
        { name: "read_file", tool_type: "function", jsonSchema: { type: "object" } },
      ] }), candidate(), context(),
    ));
    expect(events.at(-1)).toMatchObject({ state: "complete" });
  });

  test.each([
    { headers: { "retry-after": "17" }, details: [], wait: 17_000 },
    { headers: {}, details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "13s" }], wait: 13_000 },
  ])("documented backoff is not converted to request refusal: %j", async ({ headers, details, wait }) => {
    const fetcher = (async (input: RequestInfo | URL) => {
      if (!String(input).includes(":generateContent")) return new Response("{}");
      return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota).", details } }), { status: 429, headers });
    }) as typeof fetch;
    await expect(collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(request(), candidate(), context())))
      .rejects.toMatchObject({ status: 429, details: { retryAfterMs: wait } });
  });

  test("capacity RetryInfo survives mapping to the health cooldown", async () => {
    const fetcher = (async (input: RequestInfo | URL) => {
      if (!String(input).includes(":generateContent")) return new Response("{}");
      return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "No capacity available for model", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "5s" },
      ] } }), { status: 503 });
    }) as typeof fetch;
    await expect(collect(new AntigravityAdapter({ fetch: fetcher }).dispatch(request(), candidate(), context())))
      .rejects.toMatchObject({ status: 503, details: { retryAfterMs: 5_000 } });
  });

  test("resetSession drops the conversation state", async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = new AntigravityAdapter({ fetch: mockFetch(captured) });
    await collect(adapter.dispatch(request(), candidate(), context()));
    expect(adapter.sessionStateSize()).toBe(1);
    adapter.resetSession("conv-1");
    expect(adapter.sessionStateSize()).toBe(0);
    await collect(adapter.dispatch(request(), candidate(), context()));
    // Fresh trajectory after reset: step restarts at 2 with a new signed id.
    expect(String(requestOf(envelopeOf(captured))["sessionId"])).toMatch(/^-\d+$/);
    expect(String(envelopeOf(captured)["requestId"]).endsWith("/2")).toBe(true);
  });
  test("fails over to sandbox once on retryable failure, never on auth errors", async () => {
    const urls: string[] = [];
    let generateCalls = 0;
    const flakyFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (!url.includes(":generateContent") && !url.includes(":streamGenerateContent")) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      generateCalls++;
      if (generateCalls === 1) {
        return new Response(JSON.stringify({ error: "busy" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(RESPONSE_BODY), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const adapter = new AntigravityAdapter({ fetch: flakyFetch });
    const events = await collect(adapter.dispatch(request(), candidate(), context()));
    const terminal = events.at(-1) as { state?: string };
    expect(terminal.state).toBe("complete");
    const generateUrls = urls.filter((url) => url.includes(":generateContent"));
    expect(generateUrls).toHaveLength(2);
    expect(generateUrls[1]).toContain("daily-cloudcode-pa.sandbox.googleapis.com");

    // Auth failures fail closed without a sandbox attempt.
    const authGenerateUrls: string[] = [];
    const authFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes(":generateContent") && !url.includes(":streamGenerateContent")) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      authGenerateUrls.push(url);
      return new Response(JSON.stringify({ error: "denied" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const authAdapter = new AntigravityAdapter({ fetch: authFetch });
    await expect(
      collect(authAdapter.dispatch(request(), candidate(), context())),
    ).rejects.toMatchObject({ status: 401 });
    expect(authGenerateUrls).toHaveLength(1);
  });
});

describe("antigravity session helpers", () => {  test("signedAntigravitySessionId passes numeric seeds through, signs text", () => {
    expect(signedAntigravitySessionId("12345")).toBe("12345");
    expect(signedAntigravitySessionId("-12345")).toBe("-12345");
    expect(signedAntigravitySessionId("conv-1")).toMatch(/^-\d+$/);
    // Text-seeded ids differ across texts (random low bits per derivation).
    expect(signedAntigravitySessionId("hello")).not.toBe(signedAntigravitySessionId("world"));
  });

  test("antigravityThinkingBudget follows effort tiers", () => {
    expect(antigravityThinkingBudget("gemini-2.5-pro")).toBeUndefined();
    expect(antigravityThinkingBudget("gemini-3-flash-low")).toBe(1_000);
    expect(antigravityThinkingBudget("claude-sonnet-4-6")).toBe(10_000);
  });
});
