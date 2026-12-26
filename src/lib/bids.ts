import "server-only";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { bid, deal, listing, priceEvent, user } from "@/db/schema";
import { bidPhase, canBid, canPick, endAfterBid, pickBy } from "./bid-rules";
import { DealError, check, nameOf, note, type Tx } from "./deals";
import { emailDealParty, queueEmail } from "./email";
import { formatMoney } from "./money";
import { recordPriceEvent } from "./price-data";
import { isPickupOnly, MAX_OPEN_DEALS_PER_SELLER, PICK_WITHIN_HOURS } from "./rules";
import { isLocal } from "./shipping-quote";
import { shippingQuote } from "./shipping-live";

// Bidding on wanted posts. The rules are in bid-rules.ts; each change here runs in a
// transaction that locks the post, so two bids at once can't both slip under the lowest.

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** When the latest picked deal on a post was cancelled (it fell through before payment), if any. */
async function lastDealEndedAt(q: Pick<Tx, "select">, listingId: string): Promise<Date | null> {
  const [row] = await q
    .select({ at: sql<string | null>`max(${deal.cancelledAt})` })
    .from(deal)
    .where(and(eq(deal.listingId, listingId), isNotNull(deal.bidId)));
  return row?.at ? new Date(row.at) : null;
}

/** Emails a member by id, with a button to the post. */
async function emailMember(tx: Tx, userId: string, listingId: string, subject: string, body: string, label: string) {
  const [u] = await tx
    .select({ email: user.email, name: user.name, title: listing.title })
    .from(user)
    .innerJoin(listing, eq(listing.id, listingId))
    .where(eq(user.id, userId));
  if (!u) return;
  await queueEmail(tx, {
    to: u.email,
    subject: `${subject} · ${u.title}`,
    body: `Hi ${u.name},\n\n${body}`,
    link: { href: `/listings/${listingId}`, label },
  });
}

/**
 * A seller bids `cents` (whole dollars) on a post that takes bids, shipping from `shipFromZip`,
 * or lowers the bid they have. The shipping quote is fixed when they bid.
 */
export async function placeBid(listingId: string, sellerId: string, cents: number, shipFromZip: string) {
  if (!isUuid(listingId)) throw new DealError("Listing not found.");
  if (!/^\d{5}$/.test(shipFromZip)) throw new DealError("Enter the 5-digit ZIP code you'd ship from.");
  const [found] = await db.select().from(listing).where(eq(listing.id, listingId));
  if (!found) throw new DealError("Listing not found.");
  if (found.mode !== "bids") throw new DealError("This post has a set price. Accept it instead of bidding.");
  if (isPickupOnly(found.category) && !isLocal(shipFromZip, found.shipToZip)) {
    throw new DealError(`Furniture is local pickup only, and you're not near ZIP ${found.shipToZip}.`);
  }
  // Ask the carrier before locking anything. The quote depends on the price (signature over $500).
  const shippingCents = Number.isInteger(cents) && cents > 0
    ? await shippingQuote(found.category, shipFromZip, found.shipToZip, cents)
    : 0;
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!l) throw new DealError("Listing not found.");
    // Locking the seller's row stops two bids at once from both slipping under the live-bid cap.
    const [me] = await tx.select({ payoutsReady: user.payoutsEnabled }).from(user).where(eq(user.id, sellerId)).for("update");
    const now = new Date();
    const [{ lowest }] = await tx
      .select({ lowest: sql<number | null>`min(${bid.cents})` })
      .from(bid)
      .innerJoin(user, eq(user.id, bid.sellerId))
      // A suspended seller's bid must not hold the price down for everyone else.
      .where(and(eq(bid.listingId, l.id), isNull(user.suspendedAt)));
    const [mine] = await tx.select().from(bid).where(and(eq(bid.listingId, l.id), eq(bid.sellerId, sellerId)));
    const [{ live }] = await tx
      .select({ live: sql<number>`count(*)::int` })
      .from(bid)
      .innerJoin(listing, eq(listing.id, bid.listingId))
      .where(
        and(
          eq(bid.sellerId, sellerId),
          ne(bid.listingId, l.id),
          eq(listing.status, "open"),
          eq(listing.mode, "bids"),
          gt(listing.biddingEndsAt, now),
        ),
      );
    const [{ open }] = await tx
      .select({ open: sql<number>`count(*)::int` })
      .from(deal)
      .where(and(eq(deal.sellerId, sellerId), inArray(deal.stage, ["talking", "confirmed", "paid"])));
    const lowestCents = lowest === null ? null : Number(lowest);
    check(
      canBid(
        l,
        sellerId,
        cents,
        { lowestCents, myBidCents: mine?.cents ?? null, liveBids: live, openDeals: open, maxOpenDeals: MAX_OPEN_DEALS_PER_SELLER, payoutsReady: me?.payoutsReady ?? false },
        now,
      ),
    );
    // Who had the lowest bid before this one, to tell them they were outbid.
    const [prevLeader] =
      lowestCents === null
        ? []
        : await tx
            .select({ sellerId: bid.sellerId })
            .from(bid)
            .where(and(eq(bid.listingId, l.id), eq(bid.cents, lowestCents)));
    if (mine) {
      await tx.update(bid).set({ cents, shipFromZip, shippingCents, updatedAt: now }).where(eq(bid.id, mine.id));
    } else {
      await tx.insert(bid).values({ listingId: l.id, sellerId, cents, shipFromZip, shippingCents });
    }
    const endsAt = endAfterBid(l.biddingEndsAt!, now);
    await tx.update(listing).set({ biddingEndsAt: endsAt, updatedAt: now }).where(eq(listing.id, l.id));
    await recordPriceEvent(tx, { listingId: l.id, actorId: sellerId, kind: "bid", cents });

    if (prevLeader && prevLeader.sellerId !== sellerId) {
      await emailMember(
        tx,
        prevLeader.sellerId,
        l.id,
        "You've been outbid",
        `Another seller bid ${formatMoney(cents)}, under your bid of ${formatMoney(lowestCents!)}. You can bid lower until bidding ends.`,
        "See the bidding",
      );
    }
    if (lowestCents === null) {
      await emailMember(
        tx,
        l.buyerId,
        l.id,
        "Your first bid came in",
        `A seller bid ${formatMoney(cents)} (you started at ${formatMoney(l.priceCents)}). ` +
          "Sellers can keep bidding lower. You can pick any bid now, or wait until bidding ends.",
        "See the bids",
      );
    }
    return { endsAt, extended: endsAt.getTime() !== l.biddingEndsAt!.getTime() };
  });
}

/** The buyer picks a bid: opens the normal deal chat at the bid's price and shipping, and stops the bidding. */
export async function pickBid(listingId: string, bidId: string, buyerId: string): Promise<string> {
  if (!isUuid(listingId) || !isUuid(bidId)) throw new DealError("Bid not found.");
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!l) throw new DealError("Listing not found.");
    const now = new Date();
    const [b] = await tx
      .select({
        id: bid.id,
        listingId: bid.listingId,
        sellerId: bid.sellerId,
        cents: bid.cents,
        shipFromZip: bid.shipFromZip,
        shippingCents: bid.shippingCents,
        suspendedAt: user.suspendedAt,
        alreadyPicked: sql<boolean>`exists (select 1 from ${deal} where ${deal.bidId} = ${bid.id})`,
      })
      .from(bid)
      .innerJoin(user, eq(user.id, bid.sellerId))
      .where(eq(bid.id, bidId));
    if (b?.suspendedAt) throw new DealError("That seller's account isn't active. Pick another bid.");
    check(canPick(l, buyerId, b ?? null, l.id, await lastDealEndedAt(tx, l.id), now));
    await tx
      .update(listing)
      .set({
        status: "talking",
        // Picking ends the bidding now, if it was still running.
        biddingEndsAt: l.biddingEndsAt && l.biddingEndsAt > now ? now : l.biddingEndsAt,
        updatedAt: now,
      })
      .where(eq(listing.id, l.id));
    const [d] = await tx
      .insert(deal)
      .values({
        listingId: l.id,
        buyerId: l.buyerId,
        sellerId: b.sellerId,
        priceCents: b.cents,
        shipFromZip: b.shipFromZip,
        shippingCents: b.shippingCents,
        bidId: b.id,
      })
      .returning({ id: deal.id });
    await recordPriceEvent(tx, { listingId: l.id, dealId: d.id, actorId: buyerId, kind: "bid_picked", cents: b.cents });
    const [seller, buyer] = await Promise.all([nameOf(tx, b.sellerId), nameOf(tx, l.buyerId)]);
    const pickup = isPickupOnly(l.category);
    await note(
      tx,
      d.id,
      `${buyer} picked ${seller}'s bid of ${formatMoney(b.cents)}. ` +
        (pickup
          ? "This is a local pickup. "
          : `Shipping from ZIP ${b.shipFromZip} is ${formatMoney(b.shippingCents)}, paid by the buyer. `) +
        "Swap photos and agree on details before confirming. The price was set by bidding, so there are no counter-offers.",
    );
    await emailDealParty(
      tx,
      d.id,
      "seller",
      `${buyer} picked your bid`,
      `${buyer} picked your bid of ${formatMoney(b.cents)}. Open the deal to chat, send photos and confirm the details.`,
    );
    return d.id;
  });
}

export type BidView = {
  id: string;
  sellerId: string;
  sellerName: string;
  /** Sales the seller has been paid for on Yabe. */
  sellerSales: number;
  cents: number;
  shippingCents: number;
  shipFromZip: string;
  updatedAt: Date;
  /** A deal was made from this bid (it's going, or fell through). */
  picked: boolean;
};

/** Every bid on a post, lowest first. Bids from suspended sellers are left out. */
export async function bidsForListing(listingId: string): Promise<BidView[]> {
  return db
    .select({
      id: bid.id,
      sellerId: bid.sellerId,
      sellerName: user.name,
      sellerSales: user.paidSales,
      cents: bid.cents,
      shippingCents: bid.shippingCents,
      shipFromZip: bid.shipFromZip,
      updatedAt: bid.updatedAt,
      picked: sql<boolean>`exists (select 1 from ${deal} where ${deal.bidId} = ${bid.id})`,
    })
    .from(bid)
    .innerJoin(user, eq(user.id, bid.sellerId))
    .where(and(eq(bid.listingId, listingId), isNull(user.suspendedAt)))
    .orderBy(asc(bid.cents));
}

/** Where a post that takes bids stands right now, and when the buyer must pick by. */
export async function bidStatus(l: { id: string; status: string; biddingEndsAt: Date | null }, now = new Date()) {
  const ended = await lastDealEndedAt(db, l.id);
  return {
    phase: bidPhase(l, ended, now),
    pickBy: l.biddingEndsAt ? pickBy(l.biddingEndsAt, ended) : null,
  };
}

export type MyBid = {
  listingId: string;
  title: string;
  category: string;
  cents: number;
  lowestCents: number;
  status: string;
  biddingEndsAt: Date | null;
  /** The deal opened from this bid, if the buyer picked it. */
  dealId: string | null;
};

/** A seller's bids, newest first, for their Deals page. */
export async function bidsBySeller(sellerId: string): Promise<MyBid[]> {
  return db
    .select({
      listingId: listing.id,
      title: listing.title,
      category: listing.category,
      cents: bid.cents,
      lowestCents: sql<number>`(select min(b2.cents)::int from bid b2 where b2.listing_id = ${listing.id})`,
      status: listing.status,
      biddingEndsAt: listing.biddingEndsAt,
      // The listing is named too so Postgres uses the deals-by-listing index instead of reading every deal.
      dealId: sql<string | null>`(select ${deal.id} from ${deal} where ${deal.listingId} = ${bid.listingId} and ${deal.bidId} = ${bid.id} order by ${deal.createdAt} desc limit 1)`,
    })
    .from(bid)
    .innerJoin(listing, eq(listing.id, bid.listingId))
    .where(eq(bid.sellerId, sellerId))
    .orderBy(desc(bid.updatedAt))
    .limit(50);
}

// ---------------------------------------------------------------------------
// The daily job (src/app/api/cron/payouts): remind buyers to pick, close posts nobody picked.
// ---------------------------------------------------------------------------

/**
 * For every open post whose bidding has ended:
 * - with no bids: close it and tell the buyer
 * - past the time to pick: close it, tell the buyer, record it in price data
 * - otherwise: email the buyer once to pick a bid before the deadline
 */
export async function settleEndedBidding(now = new Date()) {
  const due = await db
    .select({ id: listing.id })
    .from(listing)
    .where(and(eq(listing.status, "open"), eq(listing.mode, "bids"), lt(listing.biddingEndsAt, now)));
  const out = { reminded: 0, closed: 0, failed: [] as string[] };
  for (const { id } of due) {
    try {
      await db.transaction(async (tx) => {
        const [l] = await tx.select().from(listing).where(eq(listing.id, id)).for("update");
        if (!l || l.status !== "open" || !l.biddingEndsAt) return;
        const ended = await lastDealEndedAt(tx, l.id);
        const phase = bidPhase(l, ended, now);
        if (phase === "bidding" || phase === "done") return;
        const [{ count, lowest }] = await tx
          .select({ count: sql<number>`count(*)::int`, lowest: sql<number | null>`min(${bid.cents})` })
          .from(bid)
          .where(and(eq(bid.listingId, l.id), sql`not exists (select 1 from ${deal} where ${deal.bidId} = ${bid.id})`));
        const lowestCents = lowest === null ? null : Number(lowest);
        if (phase === "expired" || count === 0) {
          await tx.update(listing).set({ status: "closed", updatedAt: now }).where(eq(listing.id, l.id));
          await recordPriceEvent(tx, {
            listingId: l.id,
            kind: "bidding_no_pick",
            cents: lowestCents,
            reason: count === 0 ? "no_bids" : "not_picked",
          });
          await emailMember(
            tx,
            l.buyerId,
            l.id,
            count === 0 ? "No bids came in" : "Your post closed",
            count === 0
              ? `Bidding ended with no bids at your starting price of ${formatMoney(l.priceCents)}, so the post closed. You can post it again, maybe with a higher starting price.`
              : `No bid was picked within ${PICK_WITHIN_HOURS} hours after bidding ended, so the post closed. You can post it again any time.`,
            "See the post",
          );
          out.closed++;
          return;
        }
        // Remind once per pick window: a reminder recorded after the window began counts.
        const windowStart = ended && ended > l.biddingEndsAt ? ended : l.biddingEndsAt;
        const [already] = await tx
          .select({ id: priceEvent.id })
          .from(priceEvent)
          .where(and(eq(priceEvent.listingId, l.id), eq(priceEvent.kind, "pick_reminder"), gt(priceEvent.createdAt, windowStart)))
          .limit(1);
        if (already) return;
        await recordPriceEvent(tx, { listingId: l.id, kind: "pick_reminder", cents: lowestCents });
        const by = pickBy(l.biddingEndsAt, ended);
        await emailMember(
          tx,
          l.buyerId,
          l.id,
          "Pick a winning bid",
          `Bidding has ended with ${count} bid${count === 1 ? "" : "s"}, the lowest at ${formatMoney(lowestCents!)}. ` +
            `Pick the one you want by ${by.toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} Central time, or the post closes.`,
          "Pick a bid",
        );
        out.reminded++;
      });
    } catch (e) {
      console.error(`Bidding settle failed for listing ${id}`, e);
      out.failed.push(id);
    }
  }
  return out;
}
