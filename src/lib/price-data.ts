import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { listing, listingView, priceEvent } from "@/db/schema";
import type { PriceEventKind, PriceRow } from "./price-data-rules";

/** The db or a transaction: price events are written inside the step they record. */
type Writer = Pick<typeof db, "insert">;

/** Adds one step to a listing's price history. Call it in the same transaction as the step. */
export async function recordPriceEvent(
  tx: Writer,
  e: { listingId: string; dealId?: string | null; actorId?: string | null; kind: PriceEventKind; cents?: number | null; reason?: string | null },
) {
  await tx.insert(priceEvent).values({
    listingId: e.listingId,
    dealId: e.dealId ?? null,
    actorId: e.actorId ?? null,
    kind: e.kind,
    cents: e.cents ?? null,
    reason: e.reason ?? null,
  });
}

/** A signed-in member other than the buyer opened the post. Never throws: a missed view must not break the page. */
export async function recordListingView(listingId: string, viewerId: string) {
  try {
    await db
      .insert(listingView)
      .values({ listingId, viewerId })
      .onConflictDoUpdate({
        target: [listingView.listingId, listingView.viewerId],
        set: { views: sql`${listingView.views} + 1`, lastSeenAt: sql`now()` },
      });
  } catch (e) {
    console.error(`Couldn't record a view of listing ${listingId}`, e);
  }
}

/**
 * Every wanted post since `since` with what happened to it, newest first: views,
 * deals, counters, the sale (the deal that was paid for and not refunded), and the reasons picked.
 */
export async function priceRows(since: Date): Promise<PriceRow[]> {
  // Spelled out in full: inside a subquery Drizzle writes a bare "id", which would mean the deal's id.
  const L = sql.raw(`"listing"."id"`);
  const rows = await db
    .select({
      listingId: listing.id,
      postedAt: listing.createdAt,
      category: listing.category,
      title: listing.title,
      brand: listing.brand,
      condition: listing.condition,
      size: listing.size,
      askedCents: listing.priceCents,
      status: listing.status,
      viewers: sql<number>`(select count(*)::int from listing_view v where v.listing_id = ${L})`,
      views: sql<number>`(select coalesce(sum(v.views), 0)::int from listing_view v where v.listing_id = ${L})`,
      deals: sql<number>`(select count(*)::int from deal d where d.listing_id = ${L})`,
      firstAcceptAt: sql<string | null>`(select min(d.created_at) from deal d where d.listing_id = ${L})`,
      counters: sql<number>`(select count(*)::int from price_event e where e.listing_id = ${L} and e.kind = 'countered')`,
      soldCents: sql<number | null>`(select d.price_cents from deal d where d.listing_id = ${L} and d.paid_at is not null and d.stage <> 'refunded' order by d.paid_at desc limit 1)`,
      shippingCents: sql<number | null>`(select d.shipping_cents from deal d where d.listing_id = ${L} and d.paid_at is not null and d.stage <> 'refunded' order by d.paid_at desc limit 1)`,
      paidAt: sql<string | null>`(select d.paid_at from deal d where d.listing_id = ${L} and d.paid_at is not null and d.stage <> 'refunded' order by d.paid_at desc limit 1)`,
      outcome: sql<string | null>`(select d.stage::text from deal d where d.listing_id = ${L} order by d.created_at desc limit 1)`,
      closeReason: sql<string | null>`(select e.reason from price_event e where e.listing_id = ${L} and e.kind in ('listing_closed', 'listing_removed') order by e.created_at desc limit 1)`,
      mode: listing.mode,
      bidders: sql<number>`(select count(*)::int from bid b where b.listing_id = ${L})`,
      lowestBidCents: sql<number | null>`(select min(b.cents) from bid b where b.listing_id = ${L})`,
      lastBackOutReason: sql<string | null>`(select e.reason from price_event e where e.listing_id = ${L} and e.kind in ('backed_out', 'unpaid_timeout') order by e.created_at desc limit 1)`,
    })
    .from(listing)
    .where(gte(listing.createdAt, since))
    .orderBy(desc(listing.createdAt));
  // Subquery timestamps come back as text; turn them into dates.
  const date = (v: string | Date | null) => (v == null ? null : new Date(v));
  return rows.map((r) => ({ ...r, firstAcceptAt: date(r.firstAcceptAt), paidAt: date(r.paidAt) }));
}

/** The reasons picked for posts taken down and deals ended since `since`, by kind. */
export async function reasonsSince(since: Date) {
  const rows = await db
    .select({ kind: priceEvent.kind, reason: priceEvent.reason, actorId: priceEvent.actorId, buyerId: listing.buyerId })
    .from(priceEvent)
    .innerJoin(listing, eq(listing.id, priceEvent.listingId))
    .where(and(gte(priceEvent.createdAt, since), inArray(priceEvent.kind, ["listing_closed", "backed_out", "unpaid_timeout"])));
  return {
    closed: rows.filter((r) => r.kind === "listing_closed").map((r) => r.reason),
    buyerBackedOut: rows.filter((r) => r.kind === "backed_out" && r.actorId === r.buyerId).map((r) => r.reason),
    sellerBackedOut: rows.filter((r) => r.kind === "backed_out" && r.actorId !== r.buyerId).map((r) => r.reason),
    unpaid: rows.filter((r) => r.kind === "unpaid_timeout").length,
  };
}
