import { describe, expect, test } from "bun:test";
import { createDefaultProviderRegistry } from "../../../src/providers/default-registry";
import { _resetOmpAgentVersion, getOmpAgentVersion } from "../../../src/providers/operations/client-versions";
import {
  buildOmpAgentHeaders,
  ompIdentityHeaders,
} from "../../../src/providers/operations/custom-cli-headers";
import type {
  ProviderDispatchContext,
  ProviderDispatchTarget,
} from "../../../src/providers/provider-registry";
import type { CanonicalRequest } from "../../../src/transport/canonical-model";

/**
 * The vendor gates on client identity: a request carrying only
 * `content-type` + `authorization` is answered
 * `403 Unsupported client: 本站仅支持编程客户端使用…` — the exact failure the
 * probe reported for `xingchi/gpt-6.1-sol` and `xingchi/gpt-6-astra`.
 *
 * These assert the identity the adapter actually stamps on the wire, captured
 * from the outbound fetch, rather than the builder's own return value: a hook
 * that is wired into the spec but dropped by the adapter would still pass a
 * builder-only test.
 */

/** Minimal SSE body so the adapter's stream transform terminates cleanly. */
function sseResponse(): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function captureFetch(sink: Record<string, string>[]): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sink.push((init?.headers as Record<string, string>) ?? {});
    return sseResponse();
  }) as unknown as typeof fetch;
}

function chatRequest(model: string): CanonicalRequest {
  return {
    model,
    messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }],
    generation_controls: {},
    stream: true,
    source_surface: "chat",
  };
}

describe("xingchi probe carries an accepted client identity", () => {
  test("omp identity builder stamps user-agent and x-agent from the resolver", () => {
    // Seed a known version so the assertion cannot depend on registry state.
    _resetOmpAgentVersion("19.1.1");
    try {
      const headers = buildOmpAgentHeaders();
      expect(headers["user-agent"]).toBe("omp/19.1.1");
      expect(headers["x-agent"]).toBe("omp");
    } finally {
      _resetOmpAgentVersion(null);
    }
  });

  test("the identity hook awaits the resolver and keeps the omp face on every wire", async () => {
    _resetOmpAgentVersion("19.1.1");
    try {
      const hook = ompIdentityHeaders();
      for (const wireFamily of ["chat", "responses", "messages"] as const) {
        const headers = await hook({}, {}, { wire_family: wireFamily });
        expect(headers["user-agent"]).toBe("omp/19.1.1");
        expect(headers["x-agent"]).toBe("omp");
      }
    } finally {
      _resetOmpAgentVersion(null);
    }
  });

  test("the xingchi adapter sends the omp identity on the wire", async () => {
    _resetOmpAgentVersion("19.1.1");
    try {
      const registry = createDefaultProviderRegistry();
      const adapter = await registry.resolve("xingchi");
      expect(adapter).toBeDefined();

      const captured: Record<string, string>[] = [];
      const target: ProviderDispatchTarget = {
        provider_id: "xingchi" as ProviderDispatchTarget["provider_id"],
        model_id: "gpt-6.1-sol",
        wire_family: "responses",
        endpoint_path: "/v1/responses",
        capabilities: {},
      };
      const context: ProviderDispatchContext = {
        credential: {
          provider_id: "xingchi" as ProviderDispatchContext["credential"]["provider_id"],
          credential_kind: "api_key",
          secret: new TextEncoder().encode("sk-test"),
        },
        deadline: Date.now() + 5_000,
        abort_signal: new AbortController().signal,
        outbound_fetch: captureFetch(captured),
      };

      for await (const _event of adapter!.dispatch(chatRequest("gpt-6.1-sol"), target, context)) {
        // drain
      }

      expect(captured).toHaveLength(1);
      const sent = captured[0]!;
      expect(sent["user-agent"]).toBe(`omp/${getOmpAgentVersion()}`);
      expect(sent["x-agent"]).toBe("omp");
      // The credential still travels, and the wire is still JSON.
      expect(sent["authorization"]).toBe("Bearer sk-test");
      expect(sent["content-type"]).toBe("application/json");
    } finally {
      _resetOmpAgentVersion(null);
    }
  });

  test("a bundled provider does not inherit the omp identity", async () => {
    const registry = createDefaultProviderRegistry();
    const adapter = await registry.resolve("openai");
    expect(adapter).toBeDefined();

    const captured: Record<string, string>[] = [];
    const target: ProviderDispatchTarget = {
      provider_id: "openai" as ProviderDispatchTarget["provider_id"],
      model_id: "gpt-4o-mini",
      wire_family: "chat",
      endpoint_path: "/v1/chat/completions",
      capabilities: {},
    };
    const context: ProviderDispatchContext = {
      credential: {
        provider_id: "openai" as ProviderDispatchContext["credential"]["provider_id"],
        credential_kind: "api_key",
        secret: new TextEncoder().encode("sk-openai"),
      },
      deadline: Date.now() + 5_000,
      abort_signal: new AbortController().signal,
      outbound_fetch: captureFetch(captured),
    };

    for await (const _event of adapter!.dispatch(chatRequest("gpt-4o-mini"), target, context)) {
      // drain
    }

    expect(captured).toHaveLength(1);
    const sent = captured[0]!;
    expect(sent["x-agent"]).toBeUndefined();
    expect(sent["user-agent"] ?? "").not.toContain("omp/");
    expect(sent["authorization"]).toBe("Bearer sk-openai");
  });
});
