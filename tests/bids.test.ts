import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { bid, deal, listing, priceEvent, user } from "@/db/schema";
import { bidPhase, canBid, endAfterBid, maxNextBidCents, pickBy, timeLeft } from "@/lib/bid-rules";
import { bidsBySeller, bidsForListing, bidStatus, pickBid, placeBid, settleEndedBidding } from "@/lib/bids";
import { acceptListing, backOut, counterOffer, getDealForUser, getMessages } from "@/lib/deals";
import { outboxFor } from "@/lib/email";
import { createListing, getListing, listBoard } from "@/lib/listings";
import { parseListingForm } from "@/lib/listing-input";
import { priceRows } from "@/lib/price-data";

const base = {
  title: "Jordan 1 Chicago",
  category: "Sneakers" as const,
  price: 300,
  condition: "New" as const,
  size: "10",
  details: null,
  shipToZip: "10001",
};
const bids = { ...base, mode: "bids" as const, biddingDays: 3 };

const HOUR = 60 * 60 * 1000;
const setEnd = (id: string, at: Date) => db.update(listing).set({ biddingEndsAt: at }).where(eq(listing.id, id));
const status = async (id: string) => (await db.select({ s: listing.status }).from(listing).where(eq(listing.id, id)))[0].s;

beforeEach(async () => {
  await db.execute(sql`truncate table "email_outbox", "price_event", "bid", "message", "deal", "listing", "user" cascade`);
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    { id: "jordan", name: "Jordan", email: "jordan@example.com", payoutsEnabled: true },
    { id: "sam", name: "Sam", email: "sam@example.com", payoutsEnabled: true },
    { id: "lee", name: "Lee", email: "lee@example.com" },
  ]);
});

describe("bid rules", () => {
  const l = { buyerId: "maya", mode: "bids", status: "open", priceCents: 300_00, biddingEndsAt: new Date(Date.now() + HOUR) };
  const facts = { lowestCents: null, myBidCents: null, liveBids: 0, openDeals: 0, maxOpenDeals: 10 };

  it("first bid at or under the start; later bids at least $1 under the lowest", () => {
    expect(canBid(l, "jordan", 300_00, facts).ok).toBe(true);
    expect(canBid(l, "jordan", 301_00, facts)).toMatchObject({ ok: false, reason: expect.stringMatching(/\$300/) });
    expect(canBid(l, "sam", 250_00, { ...facts, lowestCents: 250_00 }).ok).toBe(false);
    expect(canBid(l, "sam", 249_00, { ...facts, lowestCents: 250_00 }).ok).toBe(true);
    expect(maxNextBidCents(300_00, 250_00)).toBe(249_00);
  });

  it("no own posts, no cents, nothing under $5, not after the end, not when already lowest", () => {
    expect(canBid(l, "maya", 200_00, facts).ok).toBe(false);
    expect(canBid(l, "jordan", 199_50, facts).ok).toBe(false);
    expect(canBid(l, "jordan", 4_00, facts).ok).toBe(false);
    expect(canBid({ ...l, biddingEndsAt: new Date(Date.now() - 1000) }, "jordan", 200_00, facts).ok).toBe(false);
    expect(canBid(l, "jordan", 200_00, { ...facts, lowestCents: 250_00, myBidCents: 250_00 })).toMatchObject({ reason: /already have the lowest/ });
    expect(canBid({ ...l, mode: "flat" }, "jordan", 200_00, facts).ok).toBe(false);
    // Payouts must be set up first.
    expect(canBid(l, "jordan", 200_00, { ...facts, payoutsReady: false })).toMatchObject({ reason: /Set up payouts/ });
    // A post held for staff review can't take bids.
    expect(canBid({ ...l, screening: "held", createdAt: new Date() }, "jordan", 200_00, facts)).toMatchObject({ reason: /reviewed/ });
  });

  it("caps live bids and open deals", () => {
    expect(canBid(l, "jordan", 200_00, { ...facts, liveBids: 10 })).toMatchObject({ reason: /10 live bids/ });
    // Lowering a bid you already have is fine at the cap.
    expect(canBid(l, "jordan", 200_00, { ...facts, liveBids: 10, myBidCents: 250_00, lowestCents: 240_00 }).ok).toBe(true);
    expect(canBid(l, "jordan", 200_00, { ...facts, openDeals: 10 })).toMatchObject({ reason: /10 deals/ });
  });

  it("a late bid pushes the end back 10 minutes; an early one doesn't", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const soon = new Date("2026-12-12T10:03:00Z");
    expect(endAfterBid(soon, now).toISOString()).toBe("2026-12-12T10:10:00.000Z");
    const later = new Date("2026-12-13T10:00:00Z");
    expect(endAfterBid(later, now)).toBe(later);
  });

  it("phases: bidding, then 48 hours to pick, then expired; a failed deal restarts the pick window", () => {
    const end = new Date("2026-12-12T10:00:00Z");
    const at = (h: number) => new Date(end.getTime() + h * HOUR);
    const open = { status: "open", biddingEndsAt: end };
    expect(bidPhase(open, null, at(-1))).toBe("bidding");
    expect(bidPhase(open, null, at(47))).toBe("picking");
    expect(bidPhase(open, null, at(49))).toBe("expired");
    expect(bidPhase(open, at(40), at(49))).toBe("picking");
    expect(pickBy(end, at(40)).toISOString()).toBe(at(88).toISOString());
    expect(bidPhase({ ...open, status: "talking" }, null, at(1))).toBe("done");
  });

  it("time left reads plainly", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    expect(timeLeft(new Date(now.getTime() + 45 * 60 * 1000), now)).toBe("45 minutes");
    expect(timeLeft(new Date(now.getTime() + 27 * HOUR), now)).toBe("1 day 3 hours");
  });

  it("the post form takes a mode and a bidding length", () => {
    const form = (extra: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ title: "Shoe", category: "Sneakers", price: "100", condition: "New", shipToZip: "10001", ...extra })) f.set(k, v);
      return f;
    };
    expect(parseListingForm(form({}))).toMatchObject({ ok: true, data: { mode: "flat" } });
    expect(parseListingForm(form({ mode: "bids", biddingDays: "7" }))).toMatchObject({ ok: true, data: { mode: "bids", biddingDays: 7 } });
    expect(parseListingForm(form({ mode: "bids", biddingDays: "5" })).ok).toBe(false);
    expect(parseListingForm(form({ mode: "auction" })).ok).toBe(false);
  });
});

describe("bidding", () => {
  it("sellers bid down; the board shows the lowest; outbid sellers and the buyer are emailed", async () => {
    const id = await createListing("maya", bids);
    const posted = (await getListing(id))!;
    expect(posted.mode).toBe("bids");
    expect(posted.biddingEndsAt!.getTime() - posted.createdAt.getTime()).toBeGreaterThan(71 * HOUR);

    await placeBid(id, "jordan", 280_00, "10001");
    await expect(placeBid(id, "sam", 280_00, "10001")).rejects.toThrow(/\$279/);
    await placeBid(id, "sam", 260_00, "60614");
    await expect(placeBid(id, "maya", 200_00, "10001")).rejects.toThrow(/own post/);
    await expect(acceptListing(id, "lee", "10001")).rejects.toThrow(/takes bids/);

    const [card] = await listBoard({});
    expect(card).toMatchObject({ bidCount: 2, lowestBidCents: 260_00, priceCents: 300_00 });

    const list = await bidsForListing(id);
    expect(list.map((b) => [b.sellerName, b.cents])).toEqual([["Sam", 260_00], ["Jordan", 280_00]]);
    expect(list[0].shippingCents).toBeGreaterThan(0);

    expect((await outboxFor(["maya@example.com"])).map((m) => m.subject)).toEqual(["Your first bid came in · Jordan 1 Chicago"]);
    expect((await outboxFor(["jordan@example.com"])).map((m) => m.subject)).toEqual(["You've been outbid · Jordan 1 Chicago"]);

    // Jordan lowers; the old bid is replaced, not doubled.
    await placeBid(id, "jordan", 250_00, "10001");
    expect(await db.select().from(bid).where(eq(bid.sellerId, "jordan"))).toHaveLength(1);
    await expect(placeBid(id, "jordan", 240_00, "10001")).rejects.toThrow(/already have the lowest/);

    const events = await db.select({ kind: priceEvent.kind, cents: priceEvent.cents }).from(priceEvent).where(eq(priceEvent.listingId, id));
    expect(events.filter((e) => e.kind === "bid").map((e) => e.cents)).toEqual([280_00, 260_00, 250_00]);

    const mine = await bidsBySeller("sam");
    expect(mine[0]).toMatchObject({ cents: 260_00, lowestCents: 250_00, dealId: null });
  });

  it("two sellers bidding at once can't both take the lowest", async () => {
    const id = await createListing("maya", bids);
    const r = await Promise.allSettled([placeBid(id, "jordan", 250_00, "10001"), placeBid(id, "sam", 250_00, "10001")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });

  it("a bid in the last minutes adds time", async () => {
    const id = await createListing("maya", bids);
    await setEnd(id, new Date(Date.now() + 2 * 60 * 1000));
    const r = await placeBid(id, "jordan", 250_00, "10001");
    expect(r.extended).toBe(true);
    expect(r.endsAt.getTime()).toBeGreaterThan(Date.now() + 9 * 60 * 1000);
  });

  it("the buyer picks any bid (not only the lowest): opens the chat, stops bidding, no counters", async () => {
    const id = await createListing("maya", bids);
    await placeBid(id, "jordan", 280_00, "10001");
    await placeBid(id, "sam", 270_00, "90210");
    const jordanBid = (await bidsForListing(id)).find((b) => b.sellerId === "jordan")!;
    await expect(pickBid(id, jordanBid.id, "sam")).rejects.toThrow(/Only the buyer/);

    const dealId = await pickBid(id, jordanBid.id, "maya");
    expect(await status(id)).toBe("talking");
    const d = (await getDealForUser(dealId, "maya"))!;
    expect(d).toMatchObject({ priceCents: 280_00, sellerId: "jordan", shippingCents: jordanBid.shippingCents, bidId: jordanBid.id });
    expect((await getMessages(dealId))[0].body).toContain("Maya picked Jordan's bid of $280");
    await expect(counterOffer(dealId, "jordan", 290_00)).rejects.toThrow(/set by bidding/);
    await expect(placeBid(id, "lee", 200_00, "10001")).rejects.toThrow(/ended/);
    const samBid = (await bidsForListing(id)).find((b) => b.sellerId === "sam")!;
    await expect(pickBid(id, samBid.id, "maya")).rejects.toThrow(/already talking/);
    expect((await outboxFor(["jordan@example.com"])).some((m) => m.subject.startsWith("Maya picked your bid"))).toBe(true);
  });

  it("if the picked deal falls through, the buyer can pick another bid, but not the same one", async () => {
    const id = await createListing("maya", bids);
    await placeBid(id, "jordan", 280_00, "10001");
    await placeBid(id, "sam", 270_00, "10001");
    const [samBid, jordanBid] = await bidsForListing(id);
    const first = await pickBid(id, samBid.id, "maya");
    await backOut(first, "sam", "other");
    expect(await status(id)).toBe("open");
    // Bidding stopped at the pick, so it's off the board, but the buyer can still pick.
    expect(await listBoard({})).toHaveLength(0);
    expect((await bidStatus((await getListing(id))!)).phase).toBe("picking");
    await expect(pickBid(id, samBid.id, "maya")).rejects.toThrow(/fell through/);
    const second = await pickBid(id, jordanBid.id, "maya");
    expect((await getDealForUser(second, "maya"))?.priceCents).toBe(280_00);
  });

  it("a seller without payouts set up can't bid", async () => {
    const id = await createListing("maya", bids);
    await expect(placeBid(id, "lee", 200_00, "10001")).rejects.toThrow(/Set up payouts/);
    await db.update(user).set({ payoutsEnabled: true }).where(eq(user.id, "lee"));
    await placeBid(id, "lee", 200_00, "10001");
  });

  it("a suspended seller's bid can't be picked and isn't shown", async () => {
    const id = await createListing("maya", bids);
    await placeBid(id, "jordan", 280_00, "10001");
    const [b] = await bidsForListing(id);
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, "jordan"));
    expect(await bidsForListing(id)).toHaveLength(0);
    await expect(pickBid(id, b.id, "maya")).rejects.toThrow(/isn't active/);
  });

  it("a suspended seller's bid doesn't hold the price down, and suspending removes it", async () => {
    const { suspendMember } = await import("@/lib/admin");
    const id = await createListing("maya", bids);
    await placeBid(id, "jordan", 5_00, "10001"); // a troll bid at the floor
    await expect(placeBid(id, "sam", 100_00, "10001")).rejects.toThrow(/lowest price allowed/);
    await suspendMember("lee", "jordan");
    expect(await db.select().from(bid).where(eq(bid.listingId, id))).toHaveLength(0);
    await placeBid(id, "sam", 100_00, "10001");
    expect((await bidsForListing(id)).map((b) => b.cents)).toEqual([100_00]);
  });

  it("the daily job reminds the buyer once, then closes posts nobody picked", async () => {
    const withBids = await createListing("maya", bids);
    const noBids = await createListing("maya", bids);
    await placeBid(withBids, "jordan", 280_00, "10001");
    await setEnd(withBids, new Date(Date.now() - HOUR));
    await setEnd(noBids, new Date(Date.now() - HOUR));

    expect(await settleEndedBidding()).toMatchObject({ reminded: 1, closed: 1, failed: [] });
    expect(await status(noBids)).toBe("closed");
    expect(await status(withBids)).toBe("open");
    expect(await settleEndedBidding()).toMatchObject({ reminded: 0, closed: 0 });
    const subjects = (await outboxFor(["maya@example.com"])).map((m) => m.subject.split(" · ")[0]);
    expect(subjects).toContain("Pick a winning bid");
    expect(subjects).toContain("No bids came in");

    // Past the pick window: the post closes.
    expect(await settleEndedBidding(new Date(Date.now() + 48 * HOUR))).toMatchObject({ closed: 1 });
    expect(await status(withBids)).toBe("closed");
    const kinds = (await db.select({ k: priceEvent.kind, r: priceEvent.reason }).from(priceEvent).where(eq(priceEvent.kind, "bidding_no_pick"))).map((e) => e.r);
    expect(kinds.sort()).toEqual(["no_bids", "not_picked"]);
  });

  it("price data shows the mode, bidders and lowest bid", async () => {
    const id = await createListing("maya", bids);
    await placeBid(id, "jordan", 280_00, "10001");
    await placeBid(id, "sam", 250_00, "10001");
    await createListing("maya", base);
    const rows = await priceRows(new Date(Date.now() - HOUR));
    expect(rows.find((r) => r.listingId === id)).toMatchObject({ mode: "bids", bidders: 2, lowestBidCents: 250_00, askedCents: 300_00 });
    expect(rows.find((r) => r.listingId !== id)).toMatchObject({ mode: "flat", bidders: 0, lowestBidCents: null });
  });

  it("flat-price posts work as before", async () => {
    const id = await createListing("maya", base);
    await expect(placeBid(id, "jordan", 200_00, "10001")).rejects.toThrow(/set price/);
    const dealId = await acceptListing(id, "jordan", "10001");
    expect((await db.select({ b: deal.bidId }).from(deal).where(eq(deal.id, dealId)))[0].b).toBeNull();
  });
});
