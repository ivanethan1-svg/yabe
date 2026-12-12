import "server-only";
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { listing, user, type ListingStatus } from "@/db/schema";
import type { ListingInput } from "./listing-input";
import { recordPriceEvent } from "./price-data";
import { CLOSE_REASONS, cleanReason } from "./price-data-rules";

const withBuyer = {
  id: listing.id,
  buyerId: listing.buyerId,
  buyerName: user.name,
  title: listing.title,
  category: listing.category,
  priceCents: listing.priceCents,
  condition: listing.condition,
  brand: listing.brand,
  size: listing.size,
  details: listing.details,
  shipToZip: listing.shipToZip,
  status: listing.status,
  screening: listing.screening,
  createdAt: listing.createdAt,
};

export type ListingView = {
  id: string;
  buyerId: string;
  buyerName: string;
  title: string;
  category: string;
  priceCents: number;
  condition: string;
  brand: string | null;
  size: string | null;
  details: string | null;
  shipToZip: string;
  status: ListingStatus;
  screening: "pending" | "clear" | "held";
  createdAt: Date;
};

/**
 * Shown on the board: posts that passed the AI check (or weren't checked), and
 * posts still being checked after 2 minutes, so a slow or broken AI never hides
 * a post for long. Posts the AI held wait for staff.
 */
const onBoard = or(
  eq(listing.screening, "clear"),
  and(eq(listing.screening, "pending"), sql`${listing.createdAt} < now() - interval '2 minutes'`),
);

/** `screening: "pending"` hides the post until the AI checker has looked (see src/lib/moderation.ts). */
export async function createListing(
  buyerId: string,
  input: Omit<ListingInput, "brand"> & { brand?: string | null },
  screening: "pending" | "clear" = "clear") {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(listing)
      .values({
        buyerId,
        title: input.title,
        category: input.category,
        priceCents: input.price * 100,
        condition: input.condition,
        brand: input.brand ?? null,
        size: input.size,
        details: input.details,
        shipToZip: input.shipToZip,
        screening,
      })
      .returning({ id: listing.id });
    await recordPriceEvent(tx, { listingId: row.id, actorId: buyerId, kind: "posted", cents: input.price * 100 });
    return row.id;
  });
}

/** The wanted board: open and in-talks listings, newest first. */
export async function listBoard(opts: {
  category?: string;
  excludeBuyerId?: string;
  limit?: number;
}): Promise<ListingView[]> {
  const conditions = [inArray(listing.status, ["open", "talking"]), onBoard];
  if (opts.category) conditions.push(eq(listing.category, opts.category));
  if (opts.excludeBuyerId) conditions.push(ne(listing.buyerId, opts.excludeBuyerId));
  return db
    .select(withBuyer)
    .from(listing)
    .innerJoin(user, eq(user.id, listing.buyerId))
    .where(and(...conditions))
    .orderBy(desc(listing.createdAt))
    .limit(opts.limit ?? 120);
}

export async function listByBuyer(buyerId: string): Promise<ListingView[]> {
  return db
    .select(withBuyer)
    .from(listing)
    .innerJoin(user, eq(user.id, listing.buyerId))
    .where(eq(listing.buyerId, buyerId))
    .orderBy(desc(listing.createdAt));
}

export async function getListing(id: string): Promise<ListingView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select(withBuyer)
    .from(listing)
    .innerJoin(user, eq(user.id, listing.buyerId))
    .where(eq(listing.id, id));
  return row ?? null;
}

/**
 * The buyer takes their own listing down. Only open listings can be closed;
 * one in talks must be ended in the deal first. Returns true if it closed.
 * `reason` is a key of CLOSE_REASONS; anything else is saved as no reason.
 */
export async function closeListing(id: string, buyerId: string, reason?: string | null) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(listing)
      .set({ status: "closed", updatedAt: new Date() })
      .where(and(eq(listing.id, id), eq(listing.buyerId, buyerId), eq(listing.status, "open")))
      .returning({ id: listing.id, priceCents: listing.priceCents });
    if (rows.length !== 1) return false;
    await recordPriceEvent(tx, {
      listingId: id,
      actorId: buyerId,
      kind: "listing_closed",
      cents: rows[0].priceCents,
      reason: cleanReason(CLOSE_REASONS, reason),
    });
    return true;
  });
}
