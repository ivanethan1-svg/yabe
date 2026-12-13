import "server-only";
import { and, eq, gt, gte, inArray, isNotNull, ne, notInArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { deal, dispute, listing, moneyEntry, payment, sellerCharge, shipment, user, type JournalLine } from "@/db/schema";
import { ACCOUNTS, INCOME_ACCOUNTS, netOf } from "./books";
import { cardFeeEstimate } from "./money";
import { emailAdmins } from "./email";
import { CLAWBACK_REASON, REPEAT_TROUBLE_THRESHOLD } from "./rules";
import { median } from "./stats";

// The staff "Returns & chargebacks" numbers. Every figure comes from a record
// Yabe already keeps (deals, problem reports, labels, payments, the books), so
// each one can be traced back to the deals it counts. Nothing is estimated
// except a card fee Stripe hasn't reported yet, and the page says how many.

const DAY = 24 * 60 * 60 * 1000;
export const WINDOWS = [30, 90] as const;
export type WindowDays = (typeof WINDOWS)[number];
/** Members with this many incidents in 90 days are listed for a closer look. */
export const REPEAT_THRESHOLD = REPEAT_TROUBLE_THRESHOLD;
/** The seller-charge reason for a payout taken back after a lost chargeback (counted as a chargeback instead). */

export type Fault = "buyer" | "seller" | "none";
export type Outcome = "open" | "seller" | "partial" | "buyer" | "return";

// ---------------------------------------------------------------------------
// Pure math (tested without a database)
// ---------------------------------------------------------------------------

/** A paid deal and what happened to the last problem reported on it, if any. */
export type PaidDeal = {
  id: string;
  paidAt: Date;
  /** Null when nobody reported a problem. */
  outcome: Outcome | null;
  fault: Fault | null;
  /**
   * The deal's result is known: the seller was paid, or the buyer got money back. Deals still on
   * their way (or inside the 3 days a buyer has to report a problem) can still go wrong, so
   * rates leave them out instead of counting them as fine.
   */
  finished: boolean;
  /** Hours from the buyer's report to staff's decision. Null with no report or none decided yet. */
  hoursToSettle: number | null;
};

export type ReturnSummary = {
  days: number;
  paid: number;
  /** Paid deals whose result is known. Every rate is out of these. */
  finished: number;
  /** paid − finished: still shipping, or still inside the buyer's window to report. */
  inProgress: number;
  reported: number;
  stillOpen: number;
  sellerPaid: number;
  partial: number;
  refunded: number;
  returned: number;
  /** partial + refunded + returned: the buyer got money back after a problem. */
  moneyBack: number;
  fault: Record<Fault | "unset", number>;
  /** Median hours staff took to settle the reports they've decided. Null with none decided. */
  medianHoursToSettle: number | null;
};

/** Problems on deals paid in the last `days` days, counted by how they ended. */
export function summarizeReturns(deals: PaidDeal[], days: number, now: Date): ReturnSummary {
  const since = now.getTime() - days * DAY;
  const s: ReturnSummary = {
    days,
    paid: 0,
    finished: 0,
    inProgress: 0,
    reported: 0,
    stillOpen: 0,
    sellerPaid: 0,
    partial: 0,
    refunded: 0,
    returned: 0,
    moneyBack: 0,
    fault: { buyer: 0, seller: 0, none: 0, unset: 0 },
    medianHoursToSettle: null,
  };
  const settleHours: number[] = [];
  for (const d of deals) {
    if (d.paidAt.getTime() < since) continue;
    s.paid++;
    if (d.finished) s.finished++;
    else s.inProgress++;
    if (!d.outcome) continue;
    s.reported++;
    if (d.hoursToSettle !== null) settleHours.push(d.hoursToSettle);
    if (d.outcome === "open") s.stillOpen++;
    else if (d.outcome === "seller") s.sellerPaid++;
    else {
      if (d.outcome === "partial") s.partial++;
      if (d.outcome === "buyer") s.refunded++;
      if (d.outcome === "return") s.returned++;
      s.moneyBack++;
      s.fault[d.fault ?? "unset"]++;
    }
  }
  s.medianHoursToSettle = median(settleHours);
  return s;
}

/** What one refunded deal did to Yabe's money. */
export type DealCost = {
  /** Shipping labels Yabe bought for it (out and back). */
  labelCents: number;
  /** Stripe's card fee, which Stripe keeps when a buyer is refunded. */
  cardFeeCents: number;
  cardFeeEstimated: boolean;
  /** What Yabe kept when the deal closed (shipping, buyer protection, fees). */
  keptCents: number;
  /** Cancellation fee collected from the seller for it so far. */
  collectedCents: number;
};

export type CostSummary = {
  deals: number;
  labelCents: number;
  cardFeeCents: number;
  estimatedFees: number;
  keptCents: number;
  collectedCents: number;
  /** Costs minus what Yabe got back. Positive is a loss. */
  netCents: number;
};

export function summarizeCosts(costs: DealCost[]): CostSummary {
  const s: CostSummary = { deals: costs.length, labelCents: 0, cardFeeCents: 0, estimatedFees: 0, keptCents: 0, collectedCents: 0, netCents: 0 };
  for (const c of costs) {
    s.labelCents += c.labelCents;
    s.cardFeeCents += c.cardFeeCents;
    if (c.cardFeeEstimated) s.estimatedFees++;
    s.keptCents += c.keptCents;
    s.collectedCents += c.collectedCents;
  }
  s.netCents = s.labelCents + s.cardFeeCents - s.keptCents - s.collectedCents;
  return s;
}

/** What Yabe kept when a deal closed: the income lines of its close entry. */
export function keptAtClose(lines: JournalLine[]) {
  return INCOME_ACCOUNTS.reduce((sum, a) => sum - netOf(lines, a), 0);
}

export type Chargeback = {
  id: string;
  openedAt: Date;
  status: "open" | "won" | "lost";
  /** After a lost one on a deal whose seller was paid: "recovered", "absorbed", or null (not decided / seller wasn't paid). */
  outcome: string | null;
  amountCents: number;
};

export type ChargebackSummary = {
  days: number;
  opened: number;
  open: number;
  won: number;
  lost: number;
  disputedCents: number;
};

export function summarizeChargebacks(rows: Chargeback[], days: number, now: Date): ChargebackSummary {
  const since = now.getTime() - days * DAY;
  const s: ChargebackSummary = { days, opened: 0, open: 0, won: 0, lost: 0, disputedCents: 0 };
  for (const c of rows) {
    if (c.openedAt.getTime() < since) continue;
    s.opened++;
    s[c.status]++;
    s.disputedCents += c.amountCents;
  }
  return s;
}

/**
 * Yabe's money on chargebacks, from the books: what the banks took (and gave back on
 * wins), Stripe's chargeback fees, and what came back from the seller or the held payout.
 */
export type ChargebackMoney = { takenCents: number; feeCents: number; recoveredCents: number; netLossCents: number };

export function chargebackMoney(entries: { kind: string; lines: JournalLine[] }[]): ChargebackMoney {
  let taken = 0;
  let fees = 0;
  let recovered = 0;
  for (const e of entries) {
    const losses = netOf(e.lines, ACCOUNTS.losses);
    if (e.kind === "chargeback" || e.kind === "chargeback_won") {
      taken += losses;
      fees += netOf(e.lines, ACCOUNTS.processing);
    } else if (e.kind === "seller_clawback" || e.kind === "deal_closed") {
      // Money taken back from the seller, or the payout Yabe was still holding covering the loss.
      recovered += -losses;
    }
  }
  return { takenCents: taken, feeCents: fees, recoveredCents: recovered, netLossCents: taken + fees - recovered };
}

export type Incident =
  | "chargeback_filed"
  | "buyer_at_fault"
  | "report_turned_down"
  | "seller_at_fault"
  | "chargeback_on_sale";

export const INCIDENT_LABEL: Record<Incident, string> = {
  chargeback_filed: "Chargebacks filed",
  buyer_at_fault: "Returns on the buyer's side",
  report_turned_down: "Problem reports turned down",
  seller_at_fault: "At fault as seller",
  chargeback_on_sale: "Chargebacks on their sales",
};

export type Offender = { memberId: string; total: number; counts: Partial<Record<Incident, number>> };

/** Members with at least `threshold` incidents, most first. */
export function repeatOffenders(incidents: { memberId: string; kind: Incident }[], threshold = REPEAT_THRESHOLD): Offender[] {
  const by = new Map<string, Offender>();
  for (const i of incidents) {
    const o = by.get(i.memberId) ?? { memberId: i.memberId, total: 0, counts: {} };
    o.total++;
    o.counts[i.kind] = (o.counts[i.kind] ?? 0) + 1;
    by.set(i.memberId, o);
  }
  return [...by.values()].filter((o) => o.total >= threshold).sort((a, b) => b.total - a.total || a.memberId.localeCompare(b.memberId));
}

// ---------------------------------------------------------------------------
// Reading the records
// ---------------------------------------------------------------------------

const buyerUser = alias(user, "rm_buyer");
const sellerUser = alias(user, "rm_seller");

/** The latest problem report on each deal. */
function latestByDeal<T extends { dealId: string; createdAt: Date }>(rows: T[]) {
  const m = new Map<string, T>();
  for (const r of rows) {
    const had = m.get(r.dealId);
    if (!had || r.createdAt > had.createdAt) m.set(r.dealId, r);
  }
  return m;
}

export async function returnMetrics(now = new Date()) {
  const since90 = new Date(now.getTime() - 90 * DAY);

  // 1. Deals paid in the last 90 days, and how their problem reports ended.
  const paid = await db
    .select({ id: deal.id, paidAt: deal.paidAt, stage: deal.stage })
    .from(deal)
    .where(and(isNotNull(deal.paidAt), gte(deal.paidAt, since90)));
  const paidIds = paid.map((d) => d.id);
  const reports = paidIds.length
    ? await db
        .select({ dealId: dispute.dealId, createdAt: dispute.createdAt, resolvedAt: dispute.resolvedAt, status: dispute.status, decision: dispute.decision, fault: dispute.fault })
        .from(dispute)
        .where(inArray(dispute.dealId, paidIds))
    : [];
  const last = latestByDeal(reports);
  const paidDeals: PaidDeal[] = paid.map((d) => {
    const r = last.get(d.id);
    const outcome: Outcome | null = !r ? null : r.status === "open" ? "open" : ((r.decision as Outcome | null) ?? "open");
    const moneyBack = outcome === "partial" || outcome === "buyer" || outcome === "return";
    return {
      id: d.id,
      paidAt: d.paidAt!,
      outcome,
      fault: (r?.fault as Fault | null) ?? null,
      finished: d.stage === "completed" || d.stage === "refunded" || moneyBack,
      hoursToSettle: r?.resolvedAt ? Math.max(0, Math.round((r.resolvedAt.getTime() - r.createdAt.getTime()) / 3_600_000)) : null,
    };
  });

  // 2. What the refunded and returned deals cost Yabe (full refunds only: a partial refund comes out of the seller's payout).
  const refundedIds = paidDeals.filter((d) => d.outcome === "buyer" || d.outcome === "return").map((d) => d.id);
  const costsByWindow = await refundCosts(refundedIds);

  // 3. Chargebacks opened in the last 90 days.
  const cbRows = await db
    .select({
      id: deal.id,
      openedAt: deal.chargebackOpenedAt,
      status: deal.chargeback,
      outcome: deal.chargebackOutcome,
      disputeId: deal.chargebackDisputeId,
      buyerId: deal.buyerId,
      sellerId: deal.sellerId,
      totalCents: payment.totalCents,
    })
    .from(deal)
    .leftJoin(payment, and(eq(payment.dealId, deal.id), isNotNull(payment.chargeId)))
    .where(and(isNotNull(deal.chargeback), gte(deal.chargebackOpenedAt, since90)));
  const chargebacks: (Chargeback & { disputeId: string | null; buyerId: string; sellerId: string })[] = cbRows.map((c) => ({
    id: c.id,
    openedAt: c.openedAt!,
    status: c.status as Chargeback["status"],
    outcome: c.outcome,
    amountCents: c.totalCents ?? 0,
    disputeId: c.disputeId,
    buyerId: c.buyerId,
    sellerId: c.sellerId,
  }));
  const cbMoney = await chargebackBooks(chargebacks, now);

  // 4. Members with repeated trouble in the last 90 days.
  const offenders = await offenderList(chargebacks, since90);

  return {
    asOf: now,
    returns: WINDOWS.map((w) => summarizeReturns(paidDeals, w, now)),
    costs: WINDOWS.map((w) => {
      const since = now.getTime() - w * DAY;
      const ids = new Set(paidDeals.filter((d) => d.paidAt.getTime() >= since).map((d) => d.id));
      return { days: w, ...summarizeCosts(costsByWindow.filter((c) => ids.has(c.dealId))) };
    }),
    chargebacks: WINDOWS.map((w) => ({ ...summarizeChargebacks(chargebacks, w, now), money: cbMoney[w] })),
    lostToDecide: chargebacks.filter((c) => c.status === "lost" && !c.outcome).length,
    offenders,
    lists: await dealLists(paidDeals, chargebacks),
  };
}

async function refundCosts(ids: string[]): Promise<(DealCost & { dealId: string })[]> {
  if (ids.length === 0) return [];
  const [labels, pays, closes, charges] = await Promise.all([
    db
      .select({ dealId: shipment.dealId, cents: shipment.labelCostCents })
      .from(shipment)
      .where(and(inArray(shipment.dealId, ids), isNotNull(shipment.shippoTransactionId))),
    db
      .select({ dealId: payment.dealId, fee: payment.stripeFeeCents, total: payment.totalCents })
      .from(payment)
      .where(and(inArray(payment.dealId, ids), isNotNull(payment.chargeId))),
    db.select({ dealId: moneyEntry.dealId, lines: moneyEntry.lines }).from(moneyEntry).where(and(inArray(moneyEntry.dealId, ids), eq(moneyEntry.kind, "deal_closed"))),
    db.select({ dealId: sellerCharge.dealId, cents: sellerCharge.collectedCents }).from(sellerCharge).where(inArray(sellerCharge.dealId, ids)),
  ]);
  return ids.map((dealId) => {
    const p = pays.find((x) => x.dealId === dealId);
    const close = closes.find((x) => x.dealId === dealId);
    return {
      dealId,
      labelCents: labels.filter((l) => l.dealId === dealId).reduce((s, l) => s + (l.cents ?? 0), 0),
      cardFeeCents: p ? (p.fee ?? cardFeeEstimate(p.total)) : 0,
      cardFeeEstimated: Boolean(p && p.fee == null),
      keptCents: close ? keptAtClose(close.lines) : 0,
      collectedCents: charges.filter((c) => c.dealId === dealId).reduce((s, c) => s + c.cents, 0),
    };
  });
}

async function chargebackBooks(rows: { id: string; openedAt: Date; disputeId: string | null }[], now: Date) {
  const out = {} as Record<WindowDays, ChargebackMoney>;
  const disputeIds = rows.map((r) => r.disputeId).filter((x): x is string => Boolean(x));
  const dealIds = rows.map((r) => r.id);
  const entries =
    dealIds.length === 0
      ? []
      : await db
          .select({ kind: moneyEntry.kind, dealId: moneyEntry.dealId, stripeId: moneyEntry.stripeId, lines: moneyEntry.lines })
          .from(moneyEntry)
          .where(
            or(
              disputeIds.length ? and(inArray(moneyEntry.kind, ["chargeback", "chargeback_won"]), inArray(moneyEntry.stripeId, disputeIds)) : undefined,
              and(inArray(moneyEntry.kind, ["seller_clawback", "deal_closed"]), inArray(moneyEntry.dealId, dealIds)),
            ),
          );
  for (const w of WINDOWS) {
    const since = now.getTime() - w * DAY;
    const inWindow = rows.filter((r) => r.openedAt.getTime() >= since);
    const ids = new Set(inWindow.map((r) => r.id));
    const dus = new Set(inWindow.map((r) => r.disputeId));
    out[w] = chargebackMoney(entries.filter((e) => (e.stripeId && dus.has(e.stripeId)) || (e.dealId && ids.has(e.dealId))));
  }
  return out;
}

async function offenderList(chargebacks: { buyerId: string; sellerId: string; outcome: string | null }[], since: Date) {
  const [reports, charges] = await Promise.all([
    db
      .select({ buyerId: deal.buyerId, decision: dispute.decision, fault: dispute.fault })
      .from(dispute)
      .innerJoin(deal, eq(deal.id, dispute.dealId))
      // Cases the seller or Yabe opened (a return problem, an unconfirmed pickup) aren't the buyer's report.
      .where(and(eq(dispute.status, "resolved"), gte(dispute.resolvedAt, since), eq(dispute.openedById, deal.buyerId))),
    db
      .select({ sellerId: sellerCharge.sellerId })
      .from(sellerCharge)
      .where(and(gte(sellerCharge.createdAt, since), ne(sellerCharge.reason, CLAWBACK_REASON))),
  ]);
  const incidents: { memberId: string; kind: Incident }[] = [
    ...chargebacks.flatMap((c) => [
      { memberId: c.buyerId, kind: "chargeback_filed" as const },
      { memberId: c.sellerId, kind: "chargeback_on_sale" as const },
    ]),
    ...reports.flatMap((r): { memberId: string; kind: Incident }[] =>
      r.decision === "seller"
        ? [{ memberId: r.buyerId, kind: "report_turned_down" }]
        : r.fault === "buyer"
          ? [{ memberId: r.buyerId, kind: "buyer_at_fault" }]
          : [],
    ),
    ...charges.map((c) => ({ memberId: c.sellerId, kind: "seller_at_fault" as const })),
  ];
  const list = repeatOffenders(incidents);
  if (list.length === 0) return [];
  const people = await db
    .select({ id: user.id, name: user.name, email: user.email, suspendedAt: user.suspendedAt })
    .from(user)
    .where(inArray(user.id, list.map((o) => o.memberId)));
  return list.map((o) => ({ ...o, member: people.find((p) => p.id === o.memberId) ?? null }));
}

/** The deals behind the numbers, newest first, so staff can check any figure. */
async function dealLists(paidDeals: PaidDeal[], chargebacks: { id: string }[]) {
  const moneyBack = paidDeals.filter((d) => d.outcome === "buyer" || d.outcome === "return" || d.outcome === "partial");
  const ids = [...new Set([...moneyBack.map((d) => d.id), ...chargebacks.map((c) => c.id)])];
  if (ids.length === 0) return { moneyBack: [], chargebacks: [] };
  const rows = await db
    .select({
      id: deal.id,
      title: listing.title,
      priceCents: deal.priceCents,
      paidAt: deal.paidAt,
      buyerId: deal.buyerId,
      buyerName: buyerUser.name,
      sellerId: deal.sellerId,
      sellerName: sellerUser.name,
      chargeback: deal.chargeback,
      chargebackOutcome: deal.chargebackOutcome,
      chargebackOpenedAt: deal.chargebackOpenedAt,
    })
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .innerJoin(buyerUser, eq(buyerUser.id, deal.buyerId))
    .innerJoin(sellerUser, eq(sellerUser.id, deal.sellerId))
    .where(inArray(deal.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    moneyBack: moneyBack
      .sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())
      .map((d) => ({ ...byId.get(d.id)!, outcome: d.outcome!, fault: d.fault })),
    chargebacks: rows
      .filter((r) => r.chargeback)
      .sort((a, b) => (b.chargebackOpenedAt?.getTime() ?? 0) - (a.chargebackOpenedAt?.getTime() ?? 0)),
  };
}

/**
 * Daily: emails staff once when a member reaches REPEAT_THRESHOLD returns or chargebacks in
 * 90 days, and again each time they add another. Staff decide what to do (warn, suspend);
 * nothing happens to the member automatically.
 */
export async function alertRepeatTrouble(now = new Date()) {
  const { offenders } = await returnMetrics(now);
  const ids = offenders.map((o) => o.memberId);
  // Members who dropped back under the line start fresh, so a later relapse is told again.
  await db
    .update(user)
    .set({ troubleAlerted: 0 })
    .where(ids.length ? and(gt(user.troubleAlerted, 0), notInArray(user.id, ids)) : gt(user.troubleAlerted, 0));
  if (ids.length === 0) return { alerted: 0 };
  const seen = await db.select({ id: user.id, n: user.troubleAlerted }).from(user).where(inArray(user.id, ids));
  const fresh = offenders.filter((o) => o.total > (seen.find((u) => u.id === o.memberId)?.n ?? 0));
  if (fresh.length === 0) return { alerted: 0 };
  const lines = fresh.map((o) => {
    const what = (Object.entries(o.counts) as [Incident, number][]).map(([k, n]) => `${INCIDENT_LABEL[k].toLowerCase()}: ${n}`).join(", ");
    return `• ${o.member?.name ?? "A member"} (${o.member?.email ?? o.memberId})${o.member?.suspendedAt ? ", already suspended" : ""}: ${o.total} in 90 days (${what})`;
  });
  await db.transaction(async (tx) => {
    await emailAdmins(
      tx,
      fresh.length === 1 ? "A member keeps running into trouble on Yabe" : `${fresh.length} members keep running into trouble on Yabe`,
      `These members now have ${REPEAT_THRESHOLD} or more returns, turned-down reports or chargebacks in the last 90 days:\n\n${lines.join("\n")}\n\n` +
        "Nothing was done to them. Look at their deals and decide whether to warn or suspend.",
      { href: "/admin/returns", label: "See the members" },
    );
    for (const o of fresh) await tx.update(user).set({ troubleAlerted: o.total }).where(eq(user.id, o.memberId));
  });
  return { alerted: fresh.length };
}
