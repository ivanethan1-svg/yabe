import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notFound } from "next/navigation";
import { db } from "@/db";
import { deal, dispute, listing, message, payment, shipment, user } from "@/db/schema";
import { adminEmails } from "./email";
import { getCurrentUser, requireUser, type CurrentUser } from "./session";

// Yabe staff are the accounts whose email is listed in ADMIN_EMAILS (comma
// separated) and has been confirmed. Everyone else gets "not found" on /admin.

export function isAdmin(u: Pick<CurrentUser, "email" | "emailVerified"> | null) {
  return Boolean(u && u.emailVerified && adminEmails().includes(u.email.toLowerCase()));
}

export async function currentAdmin() {
  const me = await getCurrentUser();
  return isAdmin(me) ? me : null;
}

export async function requireAdmin(returnTo: string) {
  const me = await requireUser(returnTo);
  if (!isAdmin(me)) notFound();
  return me;
}

const buyerUser = alias(user, "buyer_user");
const sellerUser = alias(user, "seller_user");

export type DisputeRow = {
  dealId: string;
  title: string;
  priceCents: number;
  buyerName: string;
  sellerName: string;
  reason: string;
  status: "open" | "resolved";
  decision: string | null;
  openedAt: Date;
  resolvedAt: Date | null;
};

/** Open problems first (oldest first), then the 50 most recently settled. */
export async function listDisputes(): Promise<{ open: DisputeRow[]; resolved: DisputeRow[] }> {
  const base = () =>
    db
      .select({
        dealId: dispute.dealId,
        title: listing.title,
        priceCents: deal.priceCents,
        buyerName: buyerUser.name,
        sellerName: sellerUser.name,
        reason: dispute.reason,
        status: dispute.status,
        decision: dispute.decision,
        openedAt: dispute.createdAt,
        resolvedAt: dispute.resolvedAt,
      })
      .from(dispute)
      .innerJoin(deal, eq(deal.id, dispute.dealId))
      .innerJoin(listing, eq(listing.id, deal.listingId))
      .innerJoin(buyerUser, eq(buyerUser.id, deal.buyerId))
      .innerJoin(sellerUser, eq(sellerUser.id, deal.sellerId));
  const [open, resolved] = await Promise.all([
    base().where(eq(dispute.status, "open")).orderBy(asc(dispute.createdAt)),
    base().where(eq(dispute.status, "resolved")).orderBy(desc(dispute.resolvedAt)).limit(50),
  ]);
  return { open, resolved };
}

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** Everything staff need to decide a problem on one deal. */
export async function getDisputeCase(dealId: string) {
  if (!isUuid(dealId)) return null;
  const [d] = await db
    .select({
      deal,
      title: listing.title,
      category: listing.category,
      details: listing.details,
      condition: listing.condition,
      buyerName: buyerUser.name,
      buyerEmail: buyerUser.email,
      sellerName: sellerUser.name,
      sellerEmail: sellerUser.email,
    })
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .innerJoin(buyerUser, eq(buyerUser.id, deal.buyerId))
    .innerJoin(sellerUser, eq(sellerUser.id, deal.sellerId))
    .where(eq(deal.id, dealId));
  if (!d) return null;
  const [disputes, payments, shipments] = await Promise.all([
    db.select().from(dispute).where(eq(dispute.dealId, dealId)).orderBy(desc(dispute.createdAt)),
    db
      .select()
      .from(payment)
      .where(and(eq(payment.dealId, dealId), inArray(payment.status, ["succeeded", "refunded"])))
      .orderBy(desc(payment.createdAt)),
    db.select().from(shipment).where(eq(shipment.dealId, dealId)).orderBy(desc(shipment.createdAt)),
  ]);
  return { ...d, disputes, payments, shipments };
}

/** Staff may see photos from any deal with a reported problem. */
export async function photoKeyForAdmin(messageId: string) {
  if (!isUuid(messageId)) return null;
  const [row] = await db
    .select({ key: message.photoKey })
    .from(message)
    .innerJoin(dispute, eq(dispute.dealId, message.dealId))
    .where(eq(message.id, messageId))
    .limit(1);
  return row?.key ?? null;
}
