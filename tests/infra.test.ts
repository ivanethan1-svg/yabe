import { afterEach, describe, expect, it } from "vitest";

const { stripeIsLive } = await import("@/lib/mode");
const { testToolsOn } = await import("@/lib/test-tools");
const { systemCheck } = await import("@/lib/health");

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("live money safety", () => {
  it("treats secret and restricted live Stripe keys as live", () => {
    for (const [key, live] of [
      ["sk_live_abc", true],
      ["rk_live_abc", true],
      ["sk_test_abc", false],
      ["", false],
    ] as const) {
      process.env.STRIPE_SECRET_KEY = key;
      expect(stripeIsLive()).toBe(live);
    }
  });

  it("never turns on test buttons with a live key", () => {
    process.env.YABE_TEST_TOOLS = "true";
    process.env.STRIPE_SECRET_KEY = "rk_live_abc";
    expect(testToolsOn()).toBe(false);
  });
});

describe("system check", () => {
  it("flags live Stripe with a test Shippo key", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_live_abc";
    process.env.SHIPPO_API_KEY = "shippo_test_abc";
    const mode = (await systemCheck()).find((c) => c.label === "Mode")!;
    expect(mode.ok).toBe(false);
    expect(mode.detail).toContain("live Stripe needs a live Shippo key");
  });

  it("covers the daily job, emails and Stripe messages", async () => {
    const labels = (await systemCheck()).map((c) => c.label);
    expect(labels).toEqual(["Daily job", "Emails", "Stripe messages", "Mode"]);
  });
});
