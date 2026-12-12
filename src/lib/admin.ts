import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notFound, redirect } from "next/navigation";
import { db } from "@/db";
import { bid, deal, dispute, listing, message, moneyIssue, payment, reportCase, sellerCharge, session, shipment, user } from "@/db/schema";
import { queueEmail } from "./email";
import { DealError } from "./deals";
import { recordPriceEvent } from "./price-data";
import { getCurrentUser, requireUser, type CurrentUser } from "./session";
import { roleCan, staffHome, staffRoleOf, type StaffArea } from "./staff";

// Yabe staff are the owners listed in ADMIN_EMAILS plus the people an owner invited on
// the Team page (see staff.ts for the levels). Their email must be confirmed, and they sign
// in with a code from an authenticator app as well as their password. A staff account
// without codes set up can only reach /staff-codes to set them up. Everyone else gets "not found" on /admin.

type Staffish = Pick<CurrentUser, "staffRole" | "twoFactorEnabled"> | null;

/** A staff account at any level, whether or not sign-in codes are on yet. */
export function isStaffAccount(u: Pick<CurrentUser, "staffRole"> | null) {
  return Boolean(u?.staffRole);
}

/** Staff with sign-in codes on whose level covers this area. Only these get staff powers. */
export function staffCan(u: Staffish, area: StaffArea) {
  return Boolean(u && u.twoFactorEnabled && roleCan(u.staffRole, area));
}

/** Staff who handle members and deals (owners and support). */
export function isAdmin(u: Staffish) {
  return staffCan(u, "support");
}

/** The signed-in staff member with sign-in codes on, at any level. */
export async function currentAdmin() {
  const me = await getCurrentUser();
  return me && me.staffRole && me.twoFactorEnabled ? me : null;
}

/**
 * The signed-in staff member, if their level covers this area. Staff at another level are
 * sent to their own start page; everyone else gets "not found".
 */
export async function requireAdmin(returnTo: string, area: StaffArea = "support") {
  const me = await requireUser(returnTo);
  if (!me.staffRole) notFound();
  if (!me.twoFactorEnabled) redirect("/staff-codes");
  if (!roleCan(me.staffRole, area)) {
    const home = staffHome(me.staffRole);
    if (returnTo.split("?")[0] === home) notFound();
    redirect(home);
  }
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

/** Everything staff need to look into one deal. */
export async function getDealCase(dealId: string) {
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
      listingStatus: listing.status,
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

/**
 * Staff read a deal's chat and photos only when there's a reason to: the buyer
 * reported a problem, their bank disputed the charge, or a message in it was
 * reported or flagged by the AI checker. Otherwise staff see
 * the deal's facts (stage, money, tracking) but not the conversation.
 */
export async function chatOpenToStaff(dealId: string) {
  const [row] = await db
    .select({ id: deal.id })
    .from(deal)
    .where(
      and(
        eq(deal.id, dealId),
        or(
          isNotNull(deal.chargeback),
          sql`exists (select 1 from ${dispute} where ${dispute.dealId} = ${deal.id})`,
          sql`exists (select 1 from ${reportCase} where ${reportCase.dealId} = ${deal.id})`,
        ),
      ),
    );
  return Boolean(row);
}

export async function photoKeyForAdmin(messageId: string) {
  if (!isUuid(messageId)) return null;
  const [row] = await db.select({ key: message.photoKey, dealId: message.dealId }).from(message).where(eq(message.id, messageId));
  if (!row?.key || !(await chatOpenToStaff(row.dealId))) return null;
  return row.key;
}

// ---------------------------------------------------------------------------
// Looking things up
// ---------------------------------------------------------------------------

export type SearchResults = {
  members: { id: string; name: string; email: string; suspended: boolean }[];
  deals: { id: string; title: string; stage: string; priceCents: number; buyerName: string; sellerName: string }[];
  listings: { id: string; title: string; status: string; priceCents: number; buyerName: string }[];
};

/** Finds members by name or email, and deals or listings by id or title. */
export async function search(q: string): Promise<SearchResults> {
  const term = q.trim();
  if (term.length < 2) return { members: [], deals: [], listings: [] };
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const byId = isUuid(term);
  const [members, deals, listings] = await Promise.all([
    db
      .select({ id: user.id, name: user.name, email: user.email, suspendedAt: user.suspendedAt })
      .from(user)
      .where(or(ilike(user.email, like), ilike(user.name, like), eq(user.id, term)))
      .limit(25),
    db
      .select({
        id: deal.id,
        title: listing.title,
        stage: deal.stage,
        priceCents: deal.priceCents,
        buyerName: buyerUser.name,
        sellerName: sellerUser.name,
      })
      .from(deal)
      .innerJoin(listing, eq(listing.id, deal.listingId))
      .innerJoin(buyerUser, eq(buyerUser.id, deal.buyerId))
      .innerJoin(sellerUser, eq(sellerUser.id, deal.sellerId))
      .where(byId ? or(eq(deal.id, term), eq(deal.listingId, term)) : ilike(listing.title, like))
      .orderBy(desc(deal.updatedAt))
      .limit(25),
    db
      .select({ id: listing.id, title: listing.title, status: listing.status, priceCents: listing.priceCents, buyerName: user.name })
      .from(listing)
      .innerJoin(user, eq(user.id, listing.buyerId))
      .where(byId ? eq(listing.id, term) : ilike(listing.title, like))
      .orderBy(desc(listing.createdAt))
      .limit(25),
  ]);
  return {
    members: members.map(({ suspendedAt, ...m }) => ({ ...m, suspended: suspendedAt !== null })),
    deals,
    listings,
  };
}

/** Deals that need staff: open problems, chargebacks, lost packages, failing payouts. */
export async function needsAttention() {
  return db
    .select({
      id: deal.id,
      title: listing.title,
      stage: deal.stage,
      priceCents: deal.priceCents,
      chargeback: deal.chargeback,
      lostFlaggedAt: deal.lostFlaggedAt,
      payoutFailures: deal.payoutFailures,
    })
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .where(
      or(
        eq(deal.chargeback, "open"),
        // Lost chargeback on a deal that's still open: staff end it (no second refund).
        and(eq(deal.chargeback, "lost"), inArray(deal.stage, ["paid", "shipped", "delivered", "disputed", "returning"])),
        // Lost chargeback after the seller was paid: staff decide who carries it.
        and(eq(deal.chargeback, "lost"), eq(deal.stage, "completed"), isNull(deal.chargebackOutcome)),
        and(isNotNull(deal.lostFlaggedAt), eq(deal.stage, "shipped")),
        and(sql`${deal.payoutFailures} > 0`, eq(deal.stage, "delivered")),
      ),
    )
    .orderBy(asc(deal.updatedAt));
}

export async function getMember(id: string) {
  const [u] = await db.select().from(user).where(eq(user.id, id));
  if (!u) return null;
  const [listings, deals, charges] = await Promise.all([
    db.select().from(listing).where(eq(listing.buyerId, id)).orderBy(desc(listing.createdAt)).limit(100),
    db
      .select({ id: deal.id, title: listing.title, stage: deal.stage, priceCents: deal.priceCents, buyerId: deal.buyerId })
      .from(deal)
      .innerJoin(listing, eq(listing.id, deal.listingId))
      .where(or(eq(deal.buyerId, id), eq(deal.sellerId, id)))
      .orderBy(desc(deal.updatedAt))
      .limit(100),
    db.select().from(sellerCharge).where(eq(sellerCharge.sellerId, id)).orderBy(desc(sellerCharge.createdAt)).limit(100),
  ]);
  return { user: u, listings, deals, charges };
}

/** Staff cancel what's left of a seller's cancellation fee (e.g. the carrier was really at fault). */
export async function waiveSellerCharge(staffId: string, chargeId: string) {
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(sellerCharge).where(eq(sellerCharge.id, chargeId)).for("update");
    if (!c) throw new DealError("Charge not found.");
    if (c.sellerId === staffId) throw new DealError("Another staff member has to waive your own fee.");
    if (c.settledAt || c.waivedAt) throw new DealError("This fee is already settled or waived.");
    await tx.update(sellerCharge).set({ waivedAt: new Date(), waivedById: staffId }).where(eq(sellerCharge.id, c.id));
  });
}

// ---------------------------------------------------------------------------
// Staff actions
// ---------------------------------------------------------------------------

/** Whether this email belongs to a suspended account (checked at sign-in). */
export async function suspendedEmail(email: string) {
  const [row] = await db
    .select({ at: user.suspendedAt })
    .from(user)
    .where(eq(sql`lower(${user.email})`, email.trim().toLowerCase()));
  return Boolean(row?.at);
}

/**
 * Suspends a member: signs them out everywhere, blocks sign-in and takes their
 * open listings down. Deals already under way are left for staff to end one by one.
 */
export async function suspendMember(staffId: string, memberId: string) {
  if (staffId === memberId) throw new DealError("You can't suspend yourself.");
  await db.transaction(async (tx) => {
    const [u] = await tx.select().from(user).where(eq(user.id, memberId)).for("update");
    if (!u) throw new DealError("Member not found.");
    if (await staffRoleOf(u)) {
      throw new DealError("Staff accounts can't be suspended here. An owner removes them from staff on the Team page first.");
    }
    const now = new Date();
    await tx.update(user).set({ suspendedAt: now, updatedAt: now }).where(eq(user.id, memberId));
    await tx.delete(session).where(eq(session.userId, memberId));
    const closed = await tx
      .update(listing)
      .set({ status: "closed", updatedAt: now })
      .where(and(eq(listing.buyerId, memberId), eq(listing.status, "open")))
      .returning({ id: listing.id, priceCents: listing.priceCents });
    for (const l of closed) {
      await recordPriceEvent(tx, { listingId: l.id, kind: "listing_removed", cents: l.priceCents, reason: "member_suspended" });
    }
    // Their bids on posts still taking bids come off too, so a banned account can't hold the price down.
    // Bids a buyer already picked stay: a deal points at them.
    await tx.execute(sql`
      delete from ${bid} where ${bid.sellerId} = ${memberId}
        and not exists (select 1 from ${deal} where ${deal.bidId} = ${bid.id})
        and ${bid.listingId} in (select ${listing.id} from ${listing} where ${listing.status} = 'open')`);
  });
}

/** Ends every session of this account except its newest (the browser that just turned on sign-in codes). */
export async function signOutOtherSessions(userId: string) {
  await db.execute(sql`
    delete from ${session} where ${session.userId} = ${userId}
      and ${session.id} <> (select s2.id from ${session} s2 where s2.user_id = ${userId} order by s2.created_at desc limit 1)`);
}

export async function unsuspendMember(memberId: string) {
  await db.update(user).set({ suspendedAt: null, updatedAt: new Date() }).where(eq(user.id, memberId));
}

/** Staff change a member's display name (members can't change their own). */
export async function renameMember(memberId: string, name: string) {
  const clean = name.trim();
  if (clean.length < 2 || clean.length > 60) throw new DealError("Names are 2 to 60 characters.");
  await db.update(user).set({ name: clean, updatedAt: new Date() }).where(eq(user.id, memberId));
}

/** Staff take a listing off the board, for example a banned item. The buyer is emailed why. */
export async function removeListing(listingId: string, reason: string) {
  if (!isUuid(listingId)) throw new DealError("Listing not found.");
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(listing).where(eq(listing.id, listingId)).for("update");
    if (!l) throw new DealError("Listing not found.");
    if (l.status === "talking") throw new DealError("A seller is in a deal on this listing. End the deal first, which also takes the listing down.");
    if (l.status !== "open") throw new DealError("This listing is already off the board.");
    await tx.update(listing).set({ status: "closed", updatedAt: new Date() }).where(eq(listing.id, l.id));
    await recordPriceEvent(tx, { listingId: l.id, kind: "listing_removed", cents: l.priceCents, reason: "staff_removed" });
    const [buyer] = await tx.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, l.buyerId));
    await queueEmail(tx, {
      to: buyer.email,
      subject: `Yabe removed your listing · ${l.title}`,
      body: `Hi ${buyer.name},\n\nYabe staff took your wanted listing "${l.title}" off the board.\n\n${reason}`,
      link: { href: "/terms", label: "Read Yabe's rules" },
    });
  });
}

/** Money issues the daily Stripe check raised that nobody has marked handled yet. */
export async function openMoneyIssues() {
  const [r] = await db.select({ n: count() }).from(moneyIssue).where(isNull(moneyIssue.resolvedAt));
  return r.n;
}
