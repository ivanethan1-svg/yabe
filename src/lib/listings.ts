import "server-only";
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { listing, user, type ListingStatus } from "@/db/schema";
import type { ListingInput } from "./listing-input";

const withBuyer = {
  id: listing.id,
  buyerId: listing.buyerId,
  buyerName: user.name,
  title: listing.title,
  category: listing.category,
  priceCents: listing.priceCents,
  condition: listing.condition,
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
export async function createListing(buyerId: string, input: ListingInput, screening: "pending" | "clear" = "clear") {
  const [row] = await db
    .insert(listing)
    .values({
      buyerId,
      title: input.title,
      category: input.category,
      priceCents: input.price * 100,
      condition: input.condition,
      size: input.size,
      details: input.details,
      shipToZip: input.shipToZip,
      screening,
    })
    .returning({ id: listing.id });
  return row.id;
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
 */
export async function closeListing(id: string, buyerId: string) {
  const rows = await db
    .update(listing)
    .set({ status: "closed", updatedAt: new Date() })
    .where(and(eq(listing.id, id), eq(listing.buyerId, buyerId), eq(listing.status, "open")))
    .returning({ id: listing.id });
  return rows.length === 1;
}
