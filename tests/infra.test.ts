import { afterEach, describe, expect, it } from "vitest";

const { stripeIsLive } = await import("@/lib/mode");
const { testToolsOn } = await import("@/lib/test-tools");
const { systemCheck } = await import("@/lib/health");
const { envChecks, raiseSettingIssues } = await import("@/lib/settings-check");
const { db } = await import("@/db");
const { moneyIssue } = await import("@/db/schema");
const { like } = await import("drizzle-orm");

// The outside-settings check asks Shippo over the network; tests never do.
globalThis.fetch = async () => new Response("{}", { status: 401 });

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

  it("covers the daily job, emails, Stripe messages and the outside settings", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    const labels = (await systemCheck()).map((c) => c.label);
    expect(labels.slice(0, 5)).toEqual(["Daily job", "Emails", "Stripe messages", "Seller fees owed", "Mode"]);
    expect(labels).toContain("Owner emails");
    expect(labels).toContain("Photo storage");
  });
});

describe("outside settings", () => {
  const find = (key: string) => envChecks().find((c) => c.key === key)!;

  it("flags production without staff emails, a real site address or photo storage", () => {
    process.env.VERCEL_ENV = "production";
    process.env.ADMIN_EMAILS = " ";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    delete process.env.BLOB_READ_WRITE_TOKEN;
    expect(find("env:staff").ok).toBe(false);
    expect(find("env:site-url").ok).toBe(false);
    expect(find("env:photos").ok).toBe(false);
    process.env.ADMIN_EMAILS = "a@b.com";
    process.env.BETTER_AUTH_URL = "https://yabeshop.com";
    process.env.BLOB_READ_WRITE_TOKEN = "x";
    expect(find("env:staff").ok).toBe(true);
    expect(find("env:site-url").ok).toBe(true);
    expect(find("env:photos").ok).toBe(true);
  });

  it("needs a live Shippo key and webhook token once Stripe is live", () => {
    process.env.STRIPE_SECRET_KEY = "sk_live_abc";
    delete process.env.SHIPPO_API_KEY;
    expect(find("env:shippo").ok).toBe(false);
    process.env.SHIPPO_API_KEY = "shippo_live_abc";
    process.env.SHIPPO_WEBHOOK_TOKEN = "t";
    expect(find("env:shippo").ok).toBe(true);
  });

  it("catches a mistyped Business Central account list", () => {
    process.env.BC_ACCOUNT_NUMBERS = "{bad json";
    expect(find("env:bc-accounts").ok).toBe(false);
    process.env.BC_ACCOUNT_NUMBERS = '{"Stripe balanse":"10150"}';
    expect(find("env:bc-accounts").detail).toContain("Stripe balanse");
    process.env.BC_ACCOUNT_NUMBERS = '{"Stripe balance":"10150"}';
    expect(find("env:bc-accounts").ok).toBe(true);
  });

  it("raises one issue per broken setting, closes it once fixed, and raises it again if it breaks", async () => {
    await db.delete(moneyIssue).where(like(moneyIssue.key, "setting:%"));
    const broken = { key: "test:x", label: "X", ok: false, detail: "broken" };
    const fixed = { ...broken, ok: true, detail: "fine" };
    expect(await raiseSettingIssues([broken])).toBe(1);
    expect(await raiseSettingIssues([broken])).toBe(0);
    expect(await raiseSettingIssues([{ ...broken, detail: "Couldn't check: timeout" }])).toBe(0);
    await raiseSettingIssues([fixed]);
    const rows = await db.select().from(moneyIssue).where(like(moneyIssue.key, "setting:test:x%"));
    expect(rows).toHaveLength(1);
    expect(rows[0].resolvedAt).not.toBeNull();
    expect(await raiseSettingIssues([broken])).toBe(1);
  });
});
