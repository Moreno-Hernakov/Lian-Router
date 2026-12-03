import { describe, expect, test } from "bun:test";
import {
  classifyUpstreamFailure,
  isModelNotFoundFailure,
  mapUpstreamHttpError,
} from "../../../src/transport/failure-policy";
import { GatewayError } from "../../../src/transport/gateway-error";

/**
 * xingchi answers a model it will not serve from this key's group with
 *
 *   HTTP 404 {"error":{"message":"Model \"gpt-6-astra\" is not supported by
 *   any configured account in this group","type":"model_not_found"}}
 *
 * Captured from `data/telemetry-payloads/2026-12-03T08-36828.jsonb`. That is an
 * account×model verdict, not a request-shape one: a sibling account on the same
 * provider may serve the model, so the probe's account failover has to be
 * allowed to move on. Before this, the 404 classified as `invalid_request`
 * (non-retryable) and `probing-service.ts` broke out of the failover loop after
 * the first account — reporting "not supported" for a model another account
 * listed.
 */

const VENDOR_404 = {
  error: {
    message: 'Model "gpt-6-astra" is not supported by any configured account in this group',
    type: "model_not_found",
  },
};

function upstream404(body: unknown): Promise<never> {
  return mapUpstreamHttpError(
    new Response(JSON.stringify(body), {
      status: 404,
      headers: { "content-type": "application/json" },
    }),
    "xingchi",
    { presentsCredential: true },
  );
}

async function classify404(body: unknown) {
  try {
    await upstream404(body);
  } catch (error) {
    return classifyUpstreamFailure(error);
  }
  throw new Error("expected mapUpstreamHttpError to throw");
}

describe("a model-not-found 404 fails over to the next account", () => {
  test("the vendor's model_not_found 404 classifies as retryable", async () => {
    const policy = await classify404(VENDOR_404);
    expect(policy.category).toBe("model_not_found");
    expect(policy.retryable).toBe(true);
    // It is still the provider's own answer, and the vendor status is preserved
    // so the operator reads the real 404 rather than a gateway-invented one.
    expect(policy.origin).toBe("upstream");
    expect(policy.statusCode).toBe(404);
  });

  test("the marker is read from type or code, on the envelope or nested", () => {
    expect(isModelNotFoundFailure(VENDOR_404)).toBe(true);
    expect(isModelNotFoundFailure({ error: { code: "model_not_found" } })).toBe(true);
    expect(isModelNotFoundFailure({ type: "model_not_supported" })).toBe(true);
    // A route-level 404 says nothing about the model.
    expect(isModelNotFoundFailure({ error: { message: "Not Found" } })).toBe(false);
    expect(isModelNotFoundFailure({ detail: "no route" })).toBe(false);
    expect(isModelNotFoundFailure("plain text body")).toBe(false);
    expect(isModelNotFoundFailure(undefined)).toBe(false);
  });

  test("a generic 404 without the marker stays non-retryable", async () => {
    // A wrong endpoint is identical for every credential; burning 12 accounts
    // on it would be the bug this fix must not introduce.
    const policy = await classify404({ error: { message: "Not Found" } });
    expect(policy.category).toBe("invalid_request");
    expect(policy.retryable).toBe(false);
  });

  test("a request-shape 400 and 422 stay non-retryable", async () => {
    for (const status of [400, 422]) {
      try {
        await mapUpstreamHttpError(
          new Response(JSON.stringify({ error: { message: "bad request" } }), {
            status,
            headers: { "content-type": "application/json" },
          }),
          "xingchi",
          { presentsCredential: true },
        );
      } catch (error) {
        const policy = classifyUpstreamFailure(error);
        expect(policy.retryable).toBe(false);
      }
    }
  });

  test("a 404 with the marker but a 400 status keeps the status's own verdict", async () => {
    // The marker only reclassifies a 404. A 400 carrying a stray `model_not_found`
    // type is still a request-shape answer and must not start a failover storm.
    try {
      await mapUpstreamHttpError(
        new Response(JSON.stringify(VENDOR_404), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
        "xingchi",
        { presentsCredential: true },
      );
    } catch (error) {
      expect(error).toBeInstanceOf(GatewayError);
      expect(classifyUpstreamFailure(error).retryable).toBe(false);
    }
  });
});
