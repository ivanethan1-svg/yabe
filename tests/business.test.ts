import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deal, listing, moneyEntry, user } from "@/db/schema";
import { businessNumbers } from "@/lib/business";
import { priceRows } from "@/lib/price-data";

const now = new Date("2026-12-12T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

beforeEach(async () => {
  await db.execute(sql`truncate table "money_entry", "dispute", "payment", "message", "deal", "listing", "user" cascade`);
});

async function post(id: string, buyerId: string, at: Date) {
  const [l] = await db
    .insert(listing)
    .values({ buyerId, title: `Item ${id}`, category: "Sneakers", priceCents: 100_00, condition: "Used, good", shipToZip: "60614", createdAt: at })
    .returning({ id: listing.id });
  return l.id;
}

describe("how Yabe is doing", () => {
  it("counts each event in the period it happened, next to the period before", async () => {
    await db.insert(user).values([
      { id: "maya", name: "Maya", email: "maya@example.com", createdAt: daysAgo(45) },
      { id: "jordan", name: "Jordan", email: "jordan@example.com", createdAt: daysAgo(5) },
      { id: "old", name: "Old", email: "old@example.com", createdAt: daysAgo(200) },
    ]);
    const recent = await post("a", "maya", daysAgo(3));
    const earlier = await post("b", "maya", daysAgo(40));
    await post("c", "maya", daysAgo(100)); // before both periods
    await db.insert(deal).values([
      // Started in the earlier period, paid and finished in this one: each counts where it happened.
      { listingId: earlier, buyerId: "maya", sellerId: "jordan", priceCents: 120_00, stage: "completed", createdAt: daysAgo(35), paidAt: daysAgo(29), completedAt: daysAgo(20) },
      { listingId: recent, buyerId: "maya", sellerId: "jordan", priceCents: 80_00, stage: "paid", createdAt: daysAgo(2), paidAt: daysAgo(1) },
      { listingId: earlier, buyerId: "maya", sellerId: "jordan", priceCents: 50_00, stage: "completed", createdAt: daysAgo(50), paidAt: daysAgo(48), completedAt: daysAgo(41) },
      { listingId: recent, buyerId: "maya", sellerId: "jordan", priceCents: 999_00, stage: "talking", createdAt: daysAgo(1) },
    ]);
    const entry = (key: string, at: Date, lines: { account: string; debit: number; credit: number }[]) => ({ key, kind: "deal_closed", occurredAt: at, memo: key, stripeCents: 0, lines });
    await db.insert(moneyEntry).values([
      entry("a", daysAgo(20), [
        { account: "Deals in progress", debit: 140_00, credit: 0 },
        { account: "Seller fees", debit: 0, credit: 9_60 },
        { account: "Buyer protection fees", debit: 0, credit: 4_10 },
        { account: "Stripe balance", debit: 0, credit: 126_30 },
      ]),
      entry("b", daysAgo(41), [
        { account: "Deals in progress", debit: 4_00, credit: 0 },
        { account: "Seller fees", debit: 0, credit: 4_00 },
      ]),
      // A refund of fees takes income back.
      entry("c", daysAgo(2), [{ account: "Buyer protection fees", debit: 1_00, credit: 0 }, { account: "Stripe balance", debit: 0, credit: 1_00 }]),
    ]);

    const { current, previous } = await businessNumbers(now);
    expect(current).toEqual({ members: 1, posts: 1, dealsStarted: 2, dealsPaid: 2, salesCents: 200_00, dealsCompleted: 1, incomeCents: 12_70 });
    expect(previous).toEqual({ members: 1, posts: 1, dealsStarted: 2, dealsPaid: 1, salesCents: 50_00, dealsCompleted: 1, incomeCents: 4_00 });
  });

  it("is all zeros on an empty site", async () => {
    const { current, previous } = await businessNumbers(now);
    expect(current).toEqual({ members: 0, posts: 0, dealsStarted: 0, dealsPaid: 0, salesCents: 0, dealsCompleted: 0, incomeCents: 0 });
    expect(previous).toEqual(current);
  });
});

describe("price data", () => {
  it("doesn't count a refunded sale as sold", async () => {
    await db.insert(user).values([
      { id: "maya", name: "Maya", email: "maya@example.com" },
      { id: "jordan", name: "Jordan", email: "jordan@example.com" },
    ]);
    const kept = await post("kept", "maya", daysAgo(10));
    const refunded = await post("refunded", "maya", daysAgo(10));
    await db.insert(deal).values([
      { listingId: kept, buyerId: "maya", sellerId: "jordan", priceCents: 110_00, stage: "completed", paidAt: daysAgo(8) },
      { listingId: refunded, buyerId: "maya", sellerId: "jordan", priceCents: 300_00, stage: "refunded", paidAt: daysAgo(8) },
    ]);
    const rows = await priceRows(daysAgo(30));
    expect(rows.find((r) => r.listingId === kept)).toMatchObject({ soldCents: 110_00, outcome: "completed" });
    expect(rows.find((r) => r.listingId === refunded)).toMatchObject({ soldCents: null, paidAt: null, outcome: "refunded" });
  });
});
