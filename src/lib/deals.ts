import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { deal, listing, message, payment, user, type Deal, type DealStage } from "@/db/schema";
import {
  canAccept,
  canAnswerCounter,
  canBackOut,
  canChat,
  canConfirm,
  canCounter,
  canUndoConfirm,
  completesConfirm,
  type DealFacts,
  type Role,
} from "./deal-rules";
import { emailDealParty } from "./email";
import { formatMoney } from "./money";
import { allowAttempt } from "./rate-limit";
import { isPickupOnly, mentionsOffPlatform, OFF_PLATFORM_WARNING, PAY_WITHIN_HOURS } from "./rules";
import { isLocal, requoteForPrice } from "./shipping-quote";
import { shippingQuote } from "./shipping-live";
import { getStripe } from "./stripe";
import { recordPriceEvent } from "./price-data";
import { BUYER_BACK_OUT_REASONS, cleanReason, SELLER_BACK_OUT_REASONS } from "./price-data-rules";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A rule was broken. The message is safe to show to the person. */
export class DealError extends Error {}

const buyerUser = alias(user, "buyer_user");
const sellerUser = alias(user, "seller_user");

export type DealView = {
  id: string;
  listingId: string;
  title: string;
  category: string;
  shipToZip: string;
  priceCents: number;
  stage: DealStage;
  buyerId: string;
  buyerName: string;
  sellerId: string;
  sellerName: string;
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  sellerSentPhoto: boolean;
  sellerPayoutsReady: boolean;
  counterCents: number | null;
  /** Set when the buyer picked this seller's bid. Counter-offers are off then. */
  bidId: string | null;
  shippingCents: number;
  /** When both sides confirmed (the buyer's time to pay counts from here). */
  confirmedAt: Date | null;
  paidAt: Date | null;
  shippedAt: Date | null;
  carrier: string | null;
  trackingNumber: string | null;
  deliveredAt: Date | null;
  updatedAt: Date;
  /** What the buyer actually paid, sales tax included, once they've paid. Null before that. */
  paidTotalCents: number | null;
  paidTaxCents: number | null;
  /** The buyer said it's as described while a new seller's payout waits. */
  receiptConfirmed: boolean;
  /** Sales the seller has been paid for (new sellers' payouts wait longer). */
  sellerPaidSales: number;
  /** A return reached the seller, who is checking it before the buyer's refund. */
  returnDeliveredAt: Date | null;
  role: Role;
};

const dealColumns = {
  id: deal.id,
  listingId: deal.listingId,
  title: listing.title,
  category: listing.category,
  shipToZip: listing.shipToZip,
  priceCents: deal.priceCents,
  stage: deal.stage,
  buyerId: deal.buyerId,
  buyerName: buyerUser.name,
  sellerId: deal.sellerId,
  sellerName: sellerUser.name,
  buyerConfirmedAt: deal.buyerConfirmedAt,
  sellerConfirmedAt: deal.sellerConfirmedAt,
  sellerPayoutsReady: sellerUser.payoutsEnabled,
  sellerPaidSales: sellerUser.paidSales,
  receiptConfirmedAt: deal.receiptConfirmedAt,
  returnDeliveredAt: deal.returnDeliveredAt,
  counterCents: deal.counterCents,
  bidId: deal.bidId,
  shippingCents: deal.shippingCents,
  confirmedAt: deal.confirmedAt,
  paidAt: deal.paidAt,
  shippedAt: deal.shippedAt,
  carrier: deal.carrier,
  trackingNumber: deal.trackingNumber,
  deliveredAt: deal.deliveredAt,
  updatedAt: deal.updatedAt,
  paidTotalCents: sql<number | null>`(
    select ${payment.totalCents} from ${payment}
    where ${payment.dealId} = ${deal.id} and ${payment.status} in ('succeeded', 'refunded')
    order by ${payment.createdAt} desc limit 1)`.mapWith(Number),
  paidTaxCents: sql<number | null>`(
    select ${payment.taxCents} from ${payment}
    where ${payment.dealId} = ${deal.id} and ${payment.status} in ('succeeded', 'refunded')
    order by ${payment.createdAt} desc limit 1)`.mapWith(Number),
  sellerSentPhoto: sql<boolean>`exists (
    select 1 from ${message}
    where ${message.dealId} = ${deal.id}
      and ${message.senderId} = ${deal.sellerId}
      and ${message.photoKey} is not null)`,
};

function dealQuery(q: Pick<Tx, "select"> = db) {
  return q
    .select(dealColumns)
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .innerJoin(buyerUser, eq(buyerUser.id, deal.buyerId))
    .innerJoin(sellerUser, eq(sellerUser.id, deal.sellerId));
}

function toView(r: Awaited<ReturnType<typeof dealQuery>>[number], userId: string): DealView {
  const { buyerConfirmedAt, sellerConfirmedAt, receiptConfirmedAt, ...rest } = r;
  return {
    ...rest,
    receiptConfirmed: receiptConfirmedAt !== null,
    buyerConfirmed: buyerConfirmedAt !== null,
    sellerConfirmed: sellerConfirmedAt !== null,
    role: r.buyerId === userId ? "buyer" : "seller",
  };
}

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** The deal, if `userId` is its buyer or seller. Otherwise null. */
export async function getDealForUser(dealId: string, userId: string): Promise<DealView | null> {
  if (!isUuid(dealId)) return null;
  const [row] = await dealQuery()
    .where(and(eq(deal.id, dealId), or(eq(deal.buyerId, userId), eq(deal.sellerId, userId))));
  return row ? toView(row, userId) : null;
}

export async function listDealsForUser(userId: string): Promise<DealView[]> {
  const rows = await dealQuery()
    .where(or(eq(deal.buyerId, userId), eq(deal.sellerId, userId)))
    .orderBy(desc(deal.updatedAt));
  return rows.map((r) => toView(r, userId));
}

/** The live deal on a listing (not cancelled), if any. */
export async function activeDealForListing(listingId: string) {
  const [row] = await db
    .select({ id: deal.id, buyerId: deal.buyerId, sellerId: deal.sellerId })
    .from(deal)
    .where(and(eq(deal.listingId, listingId), sql`${deal.stage} <> 'cancelled'`))
    .orderBy(desc(deal.createdAt))
    .limit(1);
  return row ?? null;
}

export type ChatMessage = {
  id: string;
  senderId: string | null;
  body: string | null;
  hasPhoto: boolean;
  createdAt: Date;
};

export async function getMessages(dealId: string): Promise<ChatMessage[]> {
  return db
    .select({
      id: message.id,
      senderId: message.senderId,
      body: message.body,
      hasPhoto: sql<boolean>`${message.photoKey} is not null`,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(eq(message.dealId, dealId))
    .orderBy(asc(message.createdAt), asc(message.id));
}

/**
 * A fingerprint of everything the deal page shows, if `userId` is the deal's buyer or seller:
 * the deal itself, how many chat messages it has, its shipments and payments, and whether the
 * seller can be paid. Any change to any of them gives a new fingerprint. One small query, so
 * the open deal page can ask it every few seconds instead of reloading itself.
 */
export async function dealPulse(dealId: string, userId: string): Promise<string | null> {
  if (!isUuid(dealId)) return null;
  const [row] = await db.execute<{ v: string }>(sql`
    select md5(
      d::text
      || s.payouts_enabled::text
      || (select count(*) from message m where m.deal_id = d.id)::text
      || coalesce((select string_agg(sh::text, '' order by sh.id) from shipment sh where sh.deal_id = d.id), '')
      || coalesce((select string_agg(p::text, '' order by p.id) from payment p where p.deal_id = d.id), '')
    ) as v
    from deal d
    join "user" s on s.id = d.seller_id
    where d.id = ${dealId} and (d.buyer_id = ${userId} or d.seller_id = ${userId})`);
  return row?.v ?? null;
}

/** The storage key of a photo message, if `userId` belongs to its deal. */
export async function photoKeyForUser(messageId: string, userId: string) {
  if (!isUuid(messageId)) return null;
  const [row] = await db
    .select({ key: message.photoKey })
    .from(message)
    .innerJoin(deal, eq(deal.id, message.dealId))
    .where(and(eq(message.id, messageId), or(eq(deal.buyerId, userId), eq(deal.sellerId, userId))));
  return row?.key ?? null;
}

// ---------------------------------------------------------------------------
// Changes. Each runs in a transaction and locks the rows it checks.
// ---------------------------------------------------------------------------

export const note = (tx: Tx, dealId: string, body: string) =>
  tx.insert(message).values({ dealId, senderId: null, body });

/**
 * Lock a deal row for the rest of the transaction and gather the facts the rules need.
 * Pass `userId` to also require that they are the buyer or seller.
 */
export async function lockDeal(tx: Tx, dealId: string, userId: string | null) {
  if (!isUuid(dealId)) throw new DealError("Deal not found.");
  const [d] = await tx.select().from(deal).where(eq(deal.id, dealId)).for("update");
  if (!d || (userId !== null && d.buyerId !== userId && d.sellerId !== userId)) {
    throw new DealError("Deal not found.");
  }
  const [extra] = await tx
    .select({ category: listing.category, payoutsEnabled: user.payoutsEnabled })
    .from(listing)
    .innerJoin(user, eq(user.id, d.sellerId))
    .where(eq(listing.id, d.listingId));
  const [{ sent }] = await tx
    .select({ sent: sql<boolean>`count(*) > 0` })
    .from(message)
    .where(and(eq(message.dealId, dealId), eq(message.senderId, d.sellerId), isNotNull(message.photoKey)));
  const facts: DealFacts = {
    stage: d.stage,
    priceCents: d.priceCents,
    buyerConfirmed: d.buyerConfirmedAt !== null,
    sellerConfirmed: d.sellerConfirmedAt !== null,
    sellerSentPhoto: sent,
    sellerPayoutsReady: extra.payoutsEnabled,
    category: extra.category,
    paidAt: d.paidAt,
    deliveredAt: d.deliveredAt,
    counterCents: d.counterCents,
    fromBid: d.bidId !== null,
    receiptConfirmed: d.receiptConfirmedAt !== null,
  };
  const role: Role = d.buyerId === userId ? "buyer" : "seller";
  return { d, facts, role };
}

export const OPEN_CHARGEBACK_BLOCK =
  "Your bank is disputing a payment you made on Yabe. Until that's settled you can't post or pay for anything new. " +
  "If you didn't mean to dispute it, tell your bank to withdraw it.";

/** Whether this person's bank is disputing one of their Yabe payments right now. */
export async function hasOpenChargeback(q: Pick<Tx, "select">, buyerId: string) {
  const [{ open }] = await q
    .select({ open: sql<boolean>`count(*) > 0` })
    .from(deal)
    .where(and(eq(deal.buyerId, buyerId), eq(deal.chargeback, "open")));
  return open;
}

export async function nameOf(tx: Tx, userId: string) {
  const [u] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId));
  return u?.name ?? "Someone";
}

export function check(v: { ok: true } | { ok: false; reason: string }) {
  if (!v.ok) throw new DealError(v.reason);
}

/**
 * A seller accepts a wanted listing, shipping from `shipFromZip`. Fixes the
 * shipping quote, opens the chat and returns the deal id.
 */
export async function acceptListing(listingId: string, sellerId: string, shipFromZip: string): Promise<string> {
  if (!isUuid(listingId)) throw new DealError("Listing not found.");
  if (!/^\d{5}$/.test(shipFromZip)) throw new DealError("Enter the 5-digit ZIP code you'd ship from.");
  // Ask the carrier before locking anything: the listing's price, category and ZIP never change.
  const [found] = await db.select().from(listing).where(eq(listing.id, listingId));
  if (!found) throw new DealError("Listing not found.");
  const shippingCents = await shippingQuote(found.category, shipFromZip, found.shipToZip, found.priceCents);
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!l) throw new DealError("Listing not found.");
    // Deals that haven't shipped yet. Locking the seller's row stops two accepts at once from both slipping under the cap.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, sellerId)).for("update");
    const [{ open }] = await tx
      .select({ open: sql<number>`count(*)::int` })
      .from(deal)
      .where(and(eq(deal.sellerId, sellerId), inArray(deal.stage, ["talking", "confirmed", "paid"])));
    check(canAccept(l, sellerId, open));
    const pickup = isPickupOnly(l.category);
    if (pickup && !isLocal(shipFromZip, l.shipToZip)) {
      throw new DealError(`Furniture is local pickup only, and you're not near ZIP ${l.shipToZip}.`);
    }
    await tx.update(listing).set({ status: "talking", updatedAt: new Date() }).where(eq(listing.id, l.id));
    const [d] = await tx
      .insert(deal)
      .values({ listingId: l.id, buyerId: l.buyerId, sellerId, priceCents: l.priceCents, shipFromZip, shippingCents })
      .returning({ id: deal.id });
    await recordPriceEvent(tx, { listingId: l.id, dealId: d.id, actorId: sellerId, kind: "accepted", cents: l.priceCents });
    const [seller, buyer] = await Promise.all([nameOf(tx, sellerId), nameOf(tx, l.buyerId)]);
    await note(
      tx,
      d.id,
      `${seller} accepted ${buyer}'s offer of ${formatMoney(l.priceCents)}. ` +
        (pickup
          ? "This is a local pickup. "
          : `Shipping from ZIP ${shipFromZip} is ${formatMoney(shippingCents)}, paid by the buyer. `) +
        "Swap photos and agree on details before confirming.",
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      `${seller} accepted your offer`,
      `${seller} accepted your offer of ${formatMoney(l.priceCents)}. Open the deal to chat, see photos and agree on the details.`,
    );
    return d.id;
  });
}

export async function sendMessage(
  dealId: string,
  userId: string,
  content: { body: string } | { photoKey: string },
): Promise<string> {
  return db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, userId);
    check(canChat(d.stage));
    const [sent] = await tx.insert(message).values({ dealId, senderId: userId, ...content }).returning({ id: message.id });
    await tx.update(deal).set({ updatedAt: new Date() }).where(eq(deal.id, dealId));
    // Talk of paying or meeting outside Yabe gets a warning both sides see, once per deal.
    // The message itself still goes through: people also swap sizes and model numbers.
    if ("body" in content && mentionsOffPlatform(content.body)) {
      const [{ warned }] = await tx
        .select({ warned: sql<boolean>`count(*) > 0` })
        .from(message)
        .where(and(eq(message.dealId, dealId), sql`${message.senderId} is null`, eq(message.body, OFF_PLATFORM_WARNING)));
      if (!warned) await note(tx, dealId, OFF_PLATFORM_WARNING);
    }
    // At most one "new message" email per deal and person every 30 minutes, so a chat doesn't flood their inbox.
    const other = d.buyerId === userId ? "seller" : "buyer";
    const otherId = other === "buyer" ? d.buyerId : d.sellerId;
    if (await allowAttempt(`email:chat:${dealId}:${otherId}`, 1, 30 * 60)) {
      const name = await nameOf(tx, userId);
      await emailDealParty(
        tx,
        dealId,
        other,
        `New message from ${name}`,
        "photoKey" in content
          ? `${name} sent you a photo.`
          : `${name} wrote: "${content.body.length > 300 ? `${content.body.slice(0, 300)}…` : content.body}"`,
        "Reply",
      );
    }
    return sent.id;
  });
}

export type ConfirmResult = { bothConfirmed: boolean };

export async function confirmDeal(dealId: string, userId: string): Promise<ConfirmResult> {
  return db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, userId);
    check(canConfirm(facts, role));
    const now = new Date();
    const both = completesConfirm(facts, role);
    const patch: Partial<Deal> = role === "buyer" ? { buyerConfirmedAt: now } : { sellerConfirmedAt: now };
    if (both) Object.assign(patch, { stage: "confirmed", confirmedAt: now });
    await tx.update(deal).set({ ...patch, updatedAt: now }).where(eq(deal.id, d.id));
    const name = await nameOf(tx, userId);
    // One note, so the two sentences can never show up in the wrong order.
    await note(
      tx,
      d.id,
      `${name} confirmed the deal at ${formatMoney(d.priceCents)}.` +
        (both
          ? ` Both sides confirmed. Next, the buyer pays within ${PAY_WITHIN_HOURS} hours (or the deal is cancelled) and Yabe holds the money until delivery.`
          : ""),
    );
    if (both) {
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        "Deal confirmed: time to pay",
        `You and the seller both confirmed at ${formatMoney(d.priceCents)}. Pay within ${PAY_WITHIN_HOURS} hours to lock it in, or the deal is cancelled. Yabe holds the money until you have the item.`,
        "Pay now",
      );
    } else {
      await emailDealParty(
        tx,
        d.id,
        role === "buyer" ? "seller" : "buyer",
        `${name} confirmed the deal`,
        `${name} confirmed the deal at ${formatMoney(d.priceCents)}. Confirm too when you're ready.`,
      );
    }
    return { bothConfirmed: both };
  });
}

/** The seller counters with another whole-dollar price. Clears any confirmations. */
export async function counterOffer(dealId: string, sellerId: string, cents: number) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canCounter(facts, role, cents));
    await tx
      .update(deal)
      .set({ counterCents: cents, buyerConfirmedAt: null, sellerConfirmedAt: null, updatedAt: new Date() })
      .where(eq(deal.id, d.id));
    await recordPriceEvent(tx, { listingId: d.listingId, dealId: d.id, actorId: sellerId, kind: "countered", cents });
    await note(
      tx,
      d.id,
      `${await nameOf(tx, sellerId)} countered at ${formatMoney(cents)} (was ${formatMoney(d.priceCents)}). ` +
        `${await nameOf(tx, d.buyerId)} can accept or decline.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "You got a counter-offer",
      `${await nameOf(tx, sellerId)} countered at ${formatMoney(cents)} (your price was ${formatMoney(d.priceCents)}). Accept or decline it in the deal.`,
    );
  });
}

/** The buyer accepts or declines the pending counter-offer. Accepting makes it the deal price. */
export async function answerCounter(dealId: string, buyerId: string, accept: boolean) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canAnswerCounter(facts, role));
    const counter = d.counterCents!;
    const shippingCents = requoteForPrice(d.shippingCents, d.priceCents, counter);
    const patch = accept
      ? { priceCents: counter, shippingCents, counterCents: null, buyerConfirmedAt: null, sellerConfirmedAt: null }
      : { counterCents: null };
    await tx.update(deal).set({ ...patch, updatedAt: new Date() }).where(eq(deal.id, d.id));
    await recordPriceEvent(tx, {
      listingId: d.listingId,
      dealId: d.id,
      actorId: buyerId,
      kind: accept ? "counter_accepted" : "counter_declined",
      cents: counter,
    });
    const name = await nameOf(tx, buyerId);
    await note(
      tx,
      d.id,
      accept
        ? `${name} accepted the counter. The price is now ${formatMoney(counter)}` +
            (shippingCents !== d.shippingCents ? `, and shipping is ${formatMoney(shippingCents)}` : "") +
            ". Both sides confirm when ready."
        : `${name} declined the counter of ${formatMoney(counter)}. The price stays ${formatMoney(d.priceCents)}.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "seller",
      accept ? `${name} accepted your counter` : `${name} declined your counter`,
      accept
        ? `${name} accepted your counter. The price is now ${formatMoney(counter)}. Confirm the deal when you're ready.`
        : `${name} declined your counter of ${formatMoney(counter)}. The price stays ${formatMoney(d.priceCents)}.`,
    );
  });
}

export async function undoConfirm(dealId: string, userId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, userId);
    check(canUndoConfirm(facts, role));
    const patch: Partial<Deal> = role === "buyer" ? { buyerConfirmedAt: null } : { sellerConfirmedAt: null };
    await tx.update(deal).set({ ...patch, updatedAt: new Date() }).where(eq(deal.id, d.id));
    await note(tx, d.id, `${await nameOf(tx, userId)} took back their confirmation.`);
  });
}

/**
 * Closes any Stripe checkout pages still open for a deal that was cancelled, so
 * the buyer can't pay for it. If one gets paid anyway, the payment is refunded
 * automatically (onCheckoutCompleted only accepts payment for a confirmed deal).
 */
export async function expireOpenCheckouts(dealId: string) {
  const open = await db
    .select({ id: payment.id, sessionId: payment.checkoutSessionId })
    .from(payment)
    .where(and(eq(payment.dealId, dealId), eq(payment.status, "pending")));
  for (const p of open) {
    try {
      await getStripe().checkout.sessions.expire(p.sessionId);
      await db.update(payment).set({ status: "expired", updatedAt: new Date() }).where(eq(payment.id, p.id));
    } catch (e) {
      console.error(`Couldn't expire checkout ${p.sessionId}`, e);
    }
  }
}

/**
 * Either side backs out before the buyer pays. The listing goes back on the board.
 * `reason` is a key of BUYER_BACK_OUT_REASONS or SELLER_BACK_OUT_REASONS; anything else is saved as no reason.
 */
export async function backOut(dealId: string, userId: string, reason?: string | null) {
  await cancelBeforePayment(dealId, userId, reason);
  await expireOpenCheckouts(dealId);
}

async function cancelBeforePayment(dealId: string, userId: string, reason?: string | null) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, userId);
    check(canBackOut(facts));
    const now = new Date();
    await recordPriceEvent(tx, {
      listingId: d.listingId,
      dealId: d.id,
      actorId: userId,
      kind: "backed_out",
      cents: d.priceCents,
      reason: cleanReason(role === "buyer" ? BUYER_BACK_OUT_REASONS : SELLER_BACK_OUT_REASONS, reason),
    });
    await tx
      .update(deal)
      .set({ stage: "cancelled", cancelledById: userId, cancelledAt: now, updatedAt: now })
      .where(eq(deal.id, d.id));
    await tx
      .update(listing)
      .set({ status: "open", updatedAt: now })
      .where(and(eq(listing.id, d.listingId), eq(listing.status, "talking")));
    const name = await nameOf(tx, userId);
    await note(tx, d.id, `${name} backed out. The listing is open again.`);
    await emailDealParty(
      tx,
      d.id,
      d.buyerId === userId ? "seller" : "buyer",
      `${name} backed out`,
      d.buyerId === userId
        ? `${name} backed out of the deal. Nothing was charged.`
        : `${name} backed out of the deal. Nothing was charged, and your listing is back on the wanted board for other sellers.`,
    );
  });
}

export type SellerProfile = { id: string; name: string; memberSince: Date; completedSales: number };

/** Public facts about a seller: shown on their Yabe page, which Stripe uses as their website. */
export async function getSellerProfile(id: string): Promise<SellerProfile | null> {
  const [u] = await db
    .select({
      id: user.id,
      name: user.name,
      memberSince: user.createdAt,
      completedSales: sql<number>`count(${deal.id})::int`,
    })
    .from(user)
    .leftJoin(deal, and(eq(deal.sellerId, user.id), eq(deal.stage, "completed")))
    .where(eq(user.id, id))
    .groupBy(user.id);
  return u ?? null;
}
