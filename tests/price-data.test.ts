import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deal, listingView, priceEvent, user } from "@/db/schema";
import { acceptListing, answerCounter, backOut, counterOffer } from "@/lib/deals";
import { closeListing, createListing } from "@/lib/listings";
import { priceRows, reasonsSince, recordListingView } from "@/lib/price-data";
import { cleanReason, CLOSE_REASONS, isUntouched, median, priceCsv, reasonCounts, summarize, type PriceRow } from "@/lib/price-data-rules";

const base = {
  title: "Nike Dunk Low Panda",
  category: "Sneakers" as const,
  price: 100,
  condition: "Used, excellent" as const,
  brand: "Nike",
  size: "US 10",
  details: null,
  shipToZip: "10001",
};

const events = async (listingId: string) =>
  db
    .select({ kind: priceEvent.kind, cents: priceEvent.cents, reason: priceEvent.reason, actorId: priceEvent.actorId })
    .from(priceEvent)
    .where(eq(priceEvent.listingId, listingId))
    .orderBy(asc(priceEvent.createdAt), asc(priceEvent.id));

const longAgo = new Date("2000-01-01");

beforeEach(async () => {
  await db.execute(sql`truncate table "dispute", "payment", "message", "deal", "listing", "user" cascade`);
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    { id: "jordan", name: "Jordan", email: "jordan@example.com", payoutsEnabled: true },
    { id: "sam", name: "Sam", email: "sam@example.com", payoutsEnabled: true },
  ]);
});

describe("price history", () => {
  it("records the post, the accept, every counter and the answers, in order", async () => {
    const l = await createListing("maya", base);
    const d = await acceptListing(l, "jordan", "10001");
    await counterOffer(d, "jordan", 130_00);
    await answerCounter(d, "maya", false);
    await counterOffer(d, "jordan", 120_00);
    await answerCounter(d, "maya", true);
    expect((await events(l)).map((e) => [e.kind, e.cents])).toEqual([
      ["posted", 100_00],
      ["accepted", 100_00],
      ["countered", 130_00],
      ["counter_declined", 130_00],
      ["countered", 120_00],
      ["counter_accepted", 120_00],
    ]);
  });

  it("keeps the picked back-out reason, checked against the right side's list", async () => {
    const l = await createListing("maya", base);
    const d1 = await acceptListing(l, "jordan", "10001");
    await backOut(d1, "jordan", "price_too_low");
    const d2 = await acceptListing(l, "sam", "10001");
    // A buyer-only reason picked by... the buyer is fine; a made-up one is saved as no reason.
    await backOut(d2, "maya", "made_up");
    const out = (await events(l)).filter((e) => e.kind === "backed_out");
    expect(out).toEqual([
      { kind: "backed_out", cents: 100_00, reason: "price_too_low", actorId: "jordan" },
      { kind: "backed_out", cents: 100_00, reason: null, actorId: "maya" },
    ]);
    const r = await reasonsSince(longAgo);
    expect(r.sellerBackedOut).toEqual(["price_too_low"]);
    expect(r.buyerBackedOut).toEqual([null]);
  });

  it("a seller can't save a buyer-side reason", async () => {
    const l = await createListing("maya", base);
    const d = await acceptListing(l, "jordan", "10001");
    await backOut(d, "jordan", "price_too_high");
    expect((await events(l)).at(-1)?.reason).toBeNull();
  });

  it("keeps why the buyer took a post down", async () => {
    const l = await createListing("maya", base);
    expect(await closeListing(l, "maya", "no_sellers")).toBe(true);
    expect(await closeListing(l, "maya", "no_sellers")).toBe(false); // already closed: no second event
    expect((await events(l)).filter((e) => e.kind === "listing_closed")).toEqual([
      { kind: "listing_closed", cents: 100_00, reason: "no_sellers", actorId: "maya" },
    ]);
  });
});

describe("seller interest", () => {
  it("counts each member once, and every visit", async () => {
    const l = await createListing("maya", base);
    await recordListingView(l, "jordan");
    await recordListingView(l, "jordan");
    await recordListingView(l, "sam");
    const rows = await db.select().from(listingView).where(eq(listingView.listingId, l));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.viewerId === "jordan")?.views).toBe(2);
    const [row] = await priceRows(longAgo);
    expect(row).toMatchObject({ viewers: 2, views: 3 });
  });

  it("never throws on a bad view", async () => {
    await expect(recordListingView("00000000-0000-0000-0000-000000000000", "jordan")).resolves.toBeUndefined();
  });
});

describe("price rows and summary", () => {
  it("shows the sale price and counters for a paid deal", async () => {
    const l = await createListing("maya", base);
    const d = await acceptListing(l, "jordan", "10001");
    await counterOffer(d, "jordan", 110_00);
    await answerCounter(d, "maya", true);
    await db.update(deal).set({ stage: "paid", paidAt: new Date() }).where(eq(deal.id, d));
    const other = await createListing("sam", { ...base, price: 60, brand: null });
    const rows = await priceRows(longAgo);
    const sold = rows.find((r) => r.listingId === l)!;
    expect(sold).toMatchObject({ askedCents: 100_00, soldCents: 110_00, counters: 1, deals: 1, outcome: "paid", brand: "Nike" });
    expect(sold.firstAcceptAt).toBeInstanceOf(Date);
    expect(rows.find((r) => r.listingId === other)).toMatchObject({ soldCents: null, deals: 0, brand: null });

    const [s] = summarize(rows);
    expect(s).toMatchObject({ category: "Sneakers", posts: 2, sold: 1, medianSoldCents: 110_00, medianSoldVsAsked: 1.1, acceptedShare: 0.5, accepted: 1, counters: 1 });
  });
});

describe("rules", () => {
  const row = (over: Partial<PriceRow>): PriceRow => ({
    listingId: "x",
    postedAt: new Date("2026-12-01T00:00:00Z"),
    category: "Sneakers",
    title: "Shoe",
    brand: null,
    condition: "New",
    size: null,
    askedCents: 50_00,
    status: "open",
    viewers: 0,
    views: 0,
    deals: 0,
    firstAcceptAt: null,
    counters: 0,
    soldCents: null,
    shippingCents: null,
    paidAt: null,
    outcome: null,
    closeReason: null,
    lastBackOutReason: null,
    mode: "flat",
    bidders: 0,
    lowestBidCents: null,
    ...over,
  });

  it("median handles empty, odd and even lists", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(3); // 2.5 rounds to whole cents
  });

  it("a post is 'nobody bit' after 7 days open with no deal", () => {
    const now = new Date("2026-12-08T00:00:00Z");
    expect(isUntouched(row({}), now)).toBe(true);
    expect(isUntouched(row({}), new Date("2026-12-07T23:00:00Z"))).toBe(false);
    expect(isUntouched(row({ deals: 1 }), now)).toBe(false);
    expect(isUntouched(row({ status: "closed" }), now)).toBe(false);
  });

  it("only takes reasons from the list", () => {
    expect(cleanReason(CLOSE_REASONS, "no_sellers")).toBe("no_sellers");
    expect(cleanReason(CLOSE_REASONS, "toString")).toBeNull();
    expect(cleanReason(CLOSE_REASONS, "")).toBeNull();
    expect(reasonCounts(["a", "b", "a", null])).toEqual([
      { reason: "a", label: "a", count: 2 },
      { reason: "b", label: "b", count: 1 },
    ]);
  });

  it("the spreadsheet quotes commas and stops formulas", () => {
    const csv = priceCsv([row({ title: '=HYPERLINK("x"), "big"', brand: "A, B", soldCents: 1234_56 })]);
    const [, line] = csv.trim().split("\n");
    expect(line).toContain(`"'=HYPERLINK(""x""), ""big"""`);
    expect(line).toContain(`"A, B"`);
    expect(line).toContain("1234.56");
  });
});
