import "server-only";
import { and, asc, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { deal, listing, message, user, type Deal, type DealStage } from "@/db/schema";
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
import { formatMoney } from "./money";
import { isPickupOnly } from "./rules";
import { isLocal, requoteForPrice, shippingQuoteCents } from "./shipping-quote";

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
  shippingCents: number;
  paidAt: Date | null;
  shippedAt: Date | null;
  carrier: string | null;
  trackingNumber: string | null;
  deliveredAt: Date | null;
  updatedAt: Date;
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
  counterCents: deal.counterCents,
  shippingCents: deal.shippingCents,
  paidAt: deal.paidAt,
  shippedAt: deal.shippedAt,
  carrier: deal.carrier,
  trackingNumber: deal.trackingNumber,
  deliveredAt: deal.deliveredAt,
  updatedAt: deal.updatedAt,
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
  const { buyerConfirmedAt, sellerConfirmedAt, ...rest } = r;
  return {
    ...rest,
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
  };
  const role: Role = d.buyerId === userId ? "buyer" : "seller";
  return { d, facts, role };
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
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!l) throw new DealError("Listing not found.");
    check(canAccept(l, sellerId));
    const pickup = isPickupOnly(l.category);
    if (pickup && !isLocal(shipFromZip, l.shipToZip)) {
      throw new DealError(`Furniture is local pickup only, and you're not near ZIP ${l.shipToZip}.`);
    }
    const shippingCents = shippingQuoteCents(l.category, shipFromZip, l.shipToZip, l.priceCents);
    await tx.update(listing).set({ status: "talking", updatedAt: new Date() }).where(eq(listing.id, l.id));
    const [d] = await tx
      .insert(deal)
      .values({ listingId: l.id, buyerId: l.buyerId, sellerId, priceCents: l.priceCents, shipFromZip, shippingCents })
      .returning({ id: deal.id });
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
    return d.id;
  });
}

export async function sendMessage(
  dealId: string,
  userId: string,
  content: { body: string } | { photoKey: string },
) {
  await db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, userId);
    check(canChat(d.stage));
    await tx.insert(message).values({ dealId, senderId: userId, ...content });
    await tx.update(deal).set({ updatedAt: new Date() }).where(eq(deal.id, dealId));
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
        (both ? " Both sides confirmed. Next, the buyer pays and Yabe holds the money until delivery." : ""),
    );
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
    await note(
      tx,
      d.id,
      `${await nameOf(tx, sellerId)} countered at ${formatMoney(cents)} (was ${formatMoney(d.priceCents)}). ` +
        `${await nameOf(tx, d.buyerId)} can accept or decline.`,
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

/** Either side backs out before both confirm. The listing goes back on the board. */
export async function backOut(dealId: string, userId: string) {
  await db.transaction(async (tx) => {
    const { d, facts } = await lockDeal(tx, dealId, userId);
    check(canBackOut(facts));
    const now = new Date();
    await tx
      .update(deal)
      .set({ stage: "cancelled", cancelledById: userId, cancelledAt: now, updatedAt: now })
      .where(eq(deal.id, d.id));
    await tx
      .update(listing)
      .set({ status: "open", updatedAt: now })
      .where(and(eq(listing.id, d.listingId), eq(listing.status, "talking")));
    await note(tx, d.id, `${await nameOf(tx, userId)} backed out. The listing is open again.`);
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
