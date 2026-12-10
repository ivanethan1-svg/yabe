import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { allowAttempt } from "@/lib/rate-limit";
import { safeNext } from "@/lib/session";
import { testToolsOn } from "@/lib/test-tools";

describe("safeNext (where to go after signing in)", () => {
  it("allows paths on this site", () => {
    expect(safeNext("/deals/abc?paid=1")).toBe("/deals/abc?paid=1");
  });

  it("refuses other sites, however they're disguised", () => {
    for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "/\\/evil.com", "/\tevil", "evil.com", null]) {
      expect(safeNext(bad)).toBe("/");
    }
  });
});

describe("test tools", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("are on only when asked for, and never with a live Stripe key", () => {
    process.env.YABE_TEST_TOOLS = "true";
    process.env.STRIPE_SECRET_KEY = "sk_test_123";
    expect(testToolsOn()).toBe(true);
    process.env.STRIPE_SECRET_KEY = "sk_live_123";
    expect(testToolsOn()).toBe(false);
    process.env.STRIPE_SECRET_KEY = "sk_test_123";
    process.env.YABE_TEST_TOOLS = "false";
    expect(testToolsOn()).toBe(false);
  });
});

describe("rate limits", () => {
  beforeEach(async () => {
    await db.execute(sql`truncate table "rate_limit"`);
  });

  it("allows up to the limit, then refuses until the window passes", async () => {
    for (let i = 0; i < 3; i++) expect(await allowAttempt("t:a", 3, 60)).toBe(true);
    expect(await allowAttempt("t:a", 3, 60)).toBe(false);
    expect(await allowAttempt("t:b", 3, 60)).toBe(true); // other keys are separate
    await db.execute(sql`update "rate_limit" set window_start = now() - interval '2 minutes' where key = 't:a'`);
    expect(await allowAttempt("t:a", 3, 60)).toBe(true);
  });

  it("holds when many attempts arrive at once", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => allowAttempt("t:c", 5, 60)));
    expect(results.filter(Boolean)).toHaveLength(5);
  });
});
