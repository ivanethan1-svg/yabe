import "server-only";
import { desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { deal, dispute, listing, moneyEntry, payment, reportCase, sellerCharge, staffAction, staffLog, user } from "@/db/schema";
import { formatMoney } from "./money";
import { CLAWBACK_REASON } from "./rules";

// The staff Members log: every member, with how often refunds, chargebacks and
// reports have touched them, and a dated history on each member's page.
//
// Nothing new is stored. Every count is read from records Yabe already keeps
// (payments, the books, problem reports, chargebacks, cancellation fees, report
// cases, the staff logs), through the one list of "marks" below, so the Members
// table and a member's history can never disagree.

export const MARKS = [
  "refund_received",
  "refund_on_sale",
  "chargeback_filed",
  "chargeback_on_sale",
  "at_fault",
  "report_turned_down",
  "reported",
  "report_upheld",
] as const;
export type Mark = (typeof MARKS)[number];

/**
 * One row per mark against a member: who, what, when, and the deal or report case it
 * belongs to. A deal with two refunds (a partial, then the rest) counts once. A report
 * that staff (or the AI checker) dismissed is not a mark: anyone can be reported for nothing.
 */
function marksSql(): SQL {
  return sql`
    select d.buyer_id as member_id, 'refund_received' as kind, max(p.updated_at) as at, d.id::text as ref
      from ${payment} p join ${deal} d on d.id = p.deal_id where p.refunded_cents > 0 group by d.id
    union all
    select d.seller_id, 'refund_on_sale', max(p.updated_at), d.id::text
      from ${payment} p join ${deal} d on d.id = p.deal_id where p.refunded_cents > 0 group by d.id
    union all
    select d.buyer_id, 'chargeback_filed', coalesce(d.chargeback_opened_at, d.updated_at), d.id::text
      from ${deal} d where d.chargeback is not null
    union all
    select d.seller_id, 'chargeback_on_sale', coalesce(d.chargeback_opened_at, d.updated_at), d.id::text
      from ${deal} d where d.chargeback is not null
    union all
    select d.buyer_id, 'at_fault', coalesce(max(ds.resolved_at), max(ds.created_at)), d.id::text
      from ${dispute} ds join ${deal} d on d.id = ds.deal_id where ds.status = 'resolved' and ds.fault = 'buyer' group by d.id
    union all
    select sc.seller_id, 'at_fault', sc.created_at, sc.deal_id::text
      from ${sellerCharge} sc where sc.reason <> ${CLAWBACK_REASON}
    union all
    select d.buyer_id, 'report_turned_down', coalesce(ds.resolved_at, ds.created_at), d.id::text
      from ${dispute} ds join ${deal} d on d.id = ds.deal_id
      where ds.status = 'resolved' and ds.decision = 'seller' and ds.opened_by_id = d.buyer_id
    union all
    select rc.subject_user_id, 'reported', rc.created_at, rc.id::text
      from ${reportCase} rc where rc.subject_user_id is not null and rc.source = 'report' and rc.status <> 'dismissed'
    union all
    select rc.subject_user_id, 'report_upheld', coalesce(rc.decided_at, rc.updated_at), rc.id::text
      from ${reportCase} rc where rc.subject_user_id is not null and rc.status = 'actioned'`;
}

/** Postgres timestamps (kept in UTC) as a number the page can turn into a date. */
const ms = (col: SQL) => sql<string>`(extract(epoch from ${col}) * 1000)::bigint`;

// ---------------------------------------------------------------------------
// The Members table
// ---------------------------------------------------------------------------

export type MemberRow = {
  id: string;
  name: string;
  email: string;
  joinedAt: Date;
  suspendedAt: Date | null;
  counts: Record<Mark, number>;
  /** Different deals and report cases with a mark, so one bad deal isn't counted twice. */
  total: number;
  lastAt: Date | null;
};

export const SORTS = ["total", "last", "joined", ...MARKS] as const;
export type Sort = (typeof SORTS)[number];
export const isSort = (s: unknown): s is Sort => SORTS.includes(s as Sort);

const zero = () => Object.fromEntries(MARKS.map((k) => [k, 0])) as Record<Mark, number>;

/** Puts the counts on the members and sorts them, biggest (or newest) first. Ties go to the latest trouble. */
export function buildMemberRows(
  members: { id: string; name: string; email: string; joinedAt: Date; suspendedAt: Date | null }[],
  counts: { memberId: string; kind: Mark; n: number }[],
  totals: { memberId: string; total: number; lastAt: Date }[],
  sort: Sort = "total",
): MemberRow[] {
  const rows = new Map(members.map((m) => [m.id, { ...m, counts: zero(), total: 0, lastAt: null as Date | null }]));
  for (const c of counts) {
    const r = rows.get(c.memberId);
    if (r) r.counts[c.kind] = c.n;
  }
  for (const t of totals) {
    const r = rows.get(t.memberId);
    if (r) Object.assign(r, { total: t.total, lastAt: t.lastAt });
  }
  const time = (d: Date | null) => d?.getTime() ?? 0;
  const key = (r: MemberRow) => (sort === "total" ? r.total : sort === "last" ? time(r.lastAt) : sort === "joined" ? time(r.joinedAt) : r.counts[sort]);
  return [...rows.values()].sort(
    (a, b) => key(b) - key(a) || time(b.lastAt) - time(a.lastAt) || time(b.joinedAt) - time(a.joinedAt) || a.id.localeCompare(b.id),
  );
}

/** A member is on the watch list once anything is marked against them, or while suspended. */
export const needsWatching = (r: MemberRow) => r.total > 0 || r.suspendedAt !== null;

/** Every member with their counts. Fine for thousands of members; page it when Yabe outgrows that. */
export async function memberLog(sort: Sort = "total") {
  const [members, grouped] = await Promise.all([
    db.select({ id: user.id, name: user.name, email: user.email, joinedAt: user.createdAt, suspendedAt: user.suspendedAt }).from(user),
    // One pass over the marks: a row per member and kind, plus a row per member (kind null) for the total.
    db.execute<{ member_id: string; kind: Mark | null; n: number; last_ms: string }>(sql`
      select member_id, kind, count(distinct ref)::int as n, ${ms(sql`max(at)`)} as last_ms
        from (${marksSql()}) m group by grouping sets ((member_id, kind), (member_id))`),
  ]);
  return buildMemberRows(
    members,
    grouped.flatMap((g) => (g.kind ? [{ memberId: g.member_id, kind: g.kind, n: g.n }] : [])),
    grouped.flatMap((g) => (g.kind ? [] : [{ memberId: g.member_id, total: g.n, lastAt: new Date(Number(g.last_ms)) }])),
    sort,
  );
}

// ---------------------------------------------------------------------------
// One member's history
// ---------------------------------------------------------------------------

export const TAGS = ["Refund", "Chargeback", "Fault", "Report", "Staff"] as const;
export type Tag = (typeof TAGS)[number];

export type HistoryEvent = {
  at: Date;
  /** What kind of line it is, shown as a small label. None for plain facts like joining. */
  tag?: Tag;
  /** True for the lines counted against the member on the Members table. */
  mark: boolean;
  text: string;
  /** Extra detail in grey: the item, the reason, who on staff. */
  note?: string;
  href?: string;
};

/** How each staff step on an account reads in the member's history. */
const STAFF_STEP: Record<string, string> = {
  "Suspended a member": "Account suspended",
  "Unsuspended a member": "Suspension lifted",
  "Renamed a member": "Display name changed",
  "Waived a cancellation fee": "Cancellation fee waived",
};

const DECISION: Record<string, string> = {
  dismissed: "dismissed",
  approved: "post approved",
  removed: "post removed",
  warned: "member warned",
  suspended: "member suspended",
  reopened: "reopened",
};

const money = formatMoney;

/** Everything Yabe has on record about a member that staff would want when judging them, newest first. */
export async function memberHistory(memberId: string): Promise<HistoryEvent[]> {
  const [u] = await db.select({ createdAt: user.createdAt }).from(user).where(eq(user.id, memberId));
  if (!u) return [];
  const [marks, refunds, charges, cases, actions, logs] = await Promise.all([
    db.execute<{ kind: Mark; at_ms: string; ref: string; title: string | null; buyer_id: string; chargeback: string | null }>(sql`
      select m.kind, ${ms(sql`m.at`)} as at_ms, m.ref, l.title, d.buyer_id, d.chargeback
        from (${marksSql()}) m
        join ${deal} d on d.id::text = m.ref
        left join ${listing} l on l.id = d.listing_id
        where m.member_id = ${memberId}`),
    // Refund amounts and exact times come from the books, one line per refund.
    db
      .select({ dealId: moneyEntry.dealId, cents: moneyEntry.stripeCents, at: moneyEntry.occurredAt, buyerId: deal.buyerId, title: listing.title })
      .from(moneyEntry)
      .innerJoin(deal, eq(deal.id, moneyEntry.dealId))
      .innerJoin(listing, eq(listing.id, deal.listingId))
      .where(sql`${moneyEntry.kind} = 'refund' and (${deal.buyerId} = ${memberId} or ${deal.sellerId} = ${memberId})`),
    db.select().from(sellerCharge).where(eq(sellerCharge.sellerId, memberId)),
    db
      .select({ id: reportCase.id, status: reportCase.status, createdAt: reportCase.createdAt })
      .from(reportCase)
      .where(sql`${reportCase.subjectUserId} = ${memberId} and ${reportCase.source} = 'report'`),
    db
      .select({ at: staffAction.createdAt, action: staffAction.action, details: staffAction.details, staffName: user.name })
      .from(staffAction)
      .innerJoin(user, eq(user.id, staffAction.staffId))
      .where(sql`${staffAction.targetType} = 'member' and ${staffAction.targetId} = ${memberId}`)
      .orderBy(desc(staffAction.createdAt))
      .limit(200),
    db
      .select({ at: staffLog.createdAt, action: staffLog.action, detail: staffLog.detail, caseId: staffLog.caseId, staffName: user.name })
      .from(staffLog)
      .leftJoin(user, eq(user.id, staffLog.staffId))
      .where(eq(staffLog.memberId, memberId))
      .orderBy(desc(staffLog.createdAt))
      .limit(200),
  ]);

  const events: HistoryEvent[] = [{ at: u.createdAt, mark: false, text: "Joined Yabe" }];
  const refundedDeals = new Set(refunds.map((r) => r.dealId));
  for (const r of refunds) {
    events.push({
      at: r.at,
      tag: "Refund",
      mark: true,
      text: r.buyerId === memberId ? `Got ${money(-r.cents)} back as the buyer` : `Their buyer got ${money(-r.cents)} back`,
      note: r.title,
      href: `/admin/deals/${r.dealId}`,
    });
  }
  // Deal marks (report cases have no deal, so the join above leaves them to the list below).
  for (const m of marks) {
    const at = new Date(Number(m.at_ms));
    const on = { at, mark: true, note: m.title ?? undefined, href: `/admin/deals/${m.ref}` };
    const cb = m.chargeback === "open" ? "bank still deciding" : m.chargeback === "won" ? "Yabe won" : "Yabe lost";
    if (m.kind === "refund_received" || m.kind === "refund_on_sale") {
      // Normally shown from the books above; this covers a refund the books don't have.
      if (!refundedDeals.has(m.ref)) events.push({ ...on, tag: "Refund", text: m.kind === "refund_received" ? "Got money back as the buyer" : "Their buyer got money back" });
    } else if (m.kind === "chargeback_filed") events.push({ ...on, tag: "Chargeback", text: `Disputed the charge with their bank (${cb})` });
    else if (m.kind === "chargeback_on_sale") events.push({ ...on, tag: "Chargeback", text: `Their buyer disputed the charge with the bank (${cb})` });
    else if (m.kind === "report_turned_down") events.push({ ...on, tag: "Fault", text: "Reported a problem with a deal; staff turned it down and paid the seller" });
    else if (m.kind === "at_fault" && m.buyer_id === memberId) events.push({ ...on, tag: "Fault", text: "Found at fault as the buyer when a deal was refunded" });
    // A seller's "at_fault" shows as the cancellation fee below.
  }
  for (const c of charges) {
    const state = c.waivedAt ? "waived" : c.settledAt ? "paid" : `${money(c.amountCents - c.collectedCents)} still owed`;
    const clawback = c.reason === CLAWBACK_REASON;
    events.push({
      at: c.createdAt,
      tag: clawback ? "Chargeback" : "Fault",
      // The chargeback itself is the mark; taking the payout back is what Yabe did about it.
      mark: !clawback,
      text: clawback ? `Payout of ${money(c.amountCents)} taken back after a lost chargeback` : `Found at fault as the seller: ${money(c.amountCents)} cancellation fee`,
      note: clawback ? state : `${c.reason} · ${state}`,
      href: `/admin/deals/${c.dealId}`,
    });
  }
  for (const c of cases) {
    const dismissed = c.status === "dismissed";
    events.push({
      at: c.createdAt,
      tag: "Report",
      mark: !dismissed,
      text: dismissed ? "Reported by another member; dismissed, so it doesn't count" : "Reported by another member",
      note: dismissed ? undefined : c.status === "actioned" ? "Staff acted on it" : "Waiting for staff",
      href: `/admin/reports/${c.id}`,
    });
  }
  for (const a of actions) {
    const name = typeof a.details?.name === "string" ? ` to "${a.details.name}"` : "";
    events.push({ at: a.at, tag: "Staff", mark: false, text: `${STAFF_STEP[a.action] ?? a.action}${name}`, note: `by ${a.staffName}` });
  }
  for (const l of logs) {
    const step = l.action.startsWith("case_") ? l.action.slice(5) : l.action;
    const what = DECISION[step] ?? step;
    events.push({
      at: l.at,
      tag: "Staff",
      mark: false,
      text: `Report about them decided: ${what}`,
      note: [l.detail !== what && l.detail !== step ? l.detail : null, l.staffName ? `by ${l.staffName}` : null].filter(Boolean).join(" · ") || undefined,
      href: l.caseId ? `/admin/reports/${l.caseId}` : undefined,
    });
  }
  return events.sort((a, b) => b.at.getTime() - a.at.getTime());
}
