import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { RoutingEngine } from "../../../src/transport/routing/router";
import type { RouteCandidate, RouteSnapshot } from "../../../src/transport/routing/route-model";

const acct = (
  id: string,
  health?: "cooldown" | "unhealthy" | "degraded" | "disabled",
  options: { model?: string; cooldownUntil?: number } = {},
): RouteCandidate => ({
  provider_id: "cb",
  model_id: options.model ?? "deepseek-v4.1-flash",
  ...(health === "cooldown" && options.cooldownUntil !== undefined
    ? { cooldown_until: options.cooldownUntil }
    : {}),
  wire_family: "chat",
  endpoint: "/v1/chat/completions",
  capability_profile: {
    tools: true,
    reasoning: true,
    vision: false,
    streaming: true,
    input_modalities: ["text"],
    output_modalities: ["text"],
    generation_controls: new Set(),
    context_window: 1000,
    max_output_tokens: 1000,
  } as never,
  provider_account_id: id,
  ...(health === undefined ? {} : { health_status: health }),
});

const snap = (cs: RouteCandidate[]): RouteSnapshot =>
  ({ revision: 1, candidates: cs, combos: {}, aliases: {} }) as never as RouteSnapshot;

describe("exhausted models report unavailable, not missing", () => {
  test("all accounts in cooldown => 503 accounts_unavailable (not 404)", async () => {
    const engine = new RoutingEngine();
    const err = await engine
      .plan("cb/deepseek-v4.1-flash", snap([acct("A", "cooldown"), acct("B", "cooldown")]), null, [])
      .then(
        () => null,
        (error: unknown) => error as { code?: string; status?: number; message?: string },
      );
    expect(err?.code).toBe("accounts_unavailable");
    expect(err?.status).toBe(503);
    expect(err?.message).toContain("cb/deepseek-v4.1-flash");
  });

  test("degraded accounts stay excluded until explicitly recovered", async () => {
    const engine = new RoutingEngine();
    const err = await engine
      .plan("cb/deepseek-v4.1-flash", snap([acct("A", "degraded")]), null, [])
      .then(
        () => null,
        (error: unknown) => error as { code?: string; status?: number },
      );
    expect(err?.code).toBe("accounts_unavailable");
    expect(err?.status).toBe(503);

    const plan = await engine.plan(
      "cb/deepseek-v4.1-flash",
      snap([acct("A")]),
      null,
      [],
    );
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]?.provider_account_id).toBe("A");
  });

  test("no candidate at all => still a genuine 404 model_not_found", async () => {
    const engine = new RoutingEngine();
    const err = await engine
      .plan("cb/nope-model", snap([]), null, [])
      .then(
        () => null,
        (error: unknown) => error as { code?: string; status?: number },
      );
    expect(err?.code).toBe("model_not_found");
    expect(err?.status).toBe(404);
  });

  // ── Cooldown deadline is evaluated against the wall clock, not the epoch
  //    the snapshot was built in. A snapshot cached while an account cools
  //    must stop excluding it the moment `cooldownUntil` passes, otherwise the
  //    dispatcher keeps 503-ing on a healthy account until some unrelated
  //    write invalidates the cache.

  afterEach(() => setSystemTime());

  test("an expired cooldown stops excluding the candidate without a snapshot rebuild", async () => {
    setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const engine = new RoutingEngine();
    const snapshot = snap([
      acct("A", "cooldown", { cooldownUntil: Date.parse("2026-12-01T00:05:00.000Z") }),
    ]);

    const err = await engine.plan("cb/deepseek-v4.1-flash", snapshot, null, []).then(
      () => null,
      (error: unknown) => error as { code?: string; details?: Record<string, unknown> },
    );
    expect(err?.code).toBe("accounts_unavailable");
    // The harness learns when to come back instead of retrying blind.
    expect(err?.details?.retryAfterMs).toBe(5 * 60_000);

    setSystemTime(new Date("2026-12-01T00:05:01.000Z"));
    const plan = await engine.plan("cb/deepseek-v4.1-flash", snapshot, null, []);
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]?.provider_account_id).toBe("A");
  });

  test("accounts_unavailable carries the wait hint in details and message", async () => {
    setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const engine = new RoutingEngine();
    const err = await engine
      .plan(
        "cb/deepseek-v4.1-flash",
        snap([acct("A", "cooldown", { cooldownUntil: Date.now() + 120_000 })]),
        null,
        [],
      )
      .then(
        () => null,
        (error: unknown) => error as { message?: string; details?: Record<string, unknown> },
      );
    expect(err?.details?.retryAfterMs).toBe(120_000);
    expect(err?.details?.retryAt).toBe("2026-12-01T00:02:00.000Z");
    expect(err?.message).toContain("retry after 120s");
  });

  test("a model-scoped cooldown does not poison sibling models on the same account", async () => {
    const engine = new RoutingEngine();
    const shared = snap([
      acct("A", "cooldown", {
        model: "gemini-4-hydrogen-medium",
        cooldownUntil: Date.now() + 60_000,
      }),
      acct("A", undefined, { model: "gemini-4-hydrogen-flash" }),
    ]);
    await expect(engine.plan("cb/gemini-4-hydrogen-medium", shared, null, [])).rejects.toMatchObject({
      code: "accounts_unavailable",
    });
    const plan = await engine.plan("cb/gemini-4-hydrogen-flash", shared, null, []);
    expect(plan.candidates[0]?.model_id).toBe("gemini-4-hydrogen-flash");
  });

  test("one account recovers => the plan routes to it immediately", async () => {
    const engine = new RoutingEngine();
    const err1 = await engine
      .plan("cb/deepseek-v4.1-flash", snap([acct("A", "cooldown"), acct("B", "cooldown")]), null, [])
      .then(
        () => null,
        (error: unknown) => error as { code?: string },
      );
    expect(err1?.code).toBe("accounts_unavailable");
    const plan = await engine.plan(
      "cb/deepseek-v4.1-flash",
      snap([acct("A", "cooldown"), acct("B")]),
      null,
      [],
    );
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]?.provider_account_id).toBe("B");
  });
});
