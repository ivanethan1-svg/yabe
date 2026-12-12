import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { moneyEntry, moneyIssue, payment, type JournalLine } from "@/db/schema";
import type { Tx } from "./deals";
import { formatMoney } from "./money";

// The books: every dollar that moves is written down here as it happens, as a
// balanced journal entry (debits = credits). The staff Money report adds these
// up per day into one entry for Business Central, and the daily Stripe sync
// checks them against Stripe's own records.
//
// "Deals in progress" holds a buyer's payment (without sales tax) from the
// moment they pay until the deal finishes. Only then does Yabe's share become
// income, so a refunded deal never shows up as income.

export const ACCOUNTS = {
  stripe: "Stripe balance",
  bank: "Business checking",
  dealsInProgress: "Deals in progress",
  salesTax: "Sales tax owed",
  sellerFees: "Seller fees",
  protection: "Buyer protection fees",
  shipping: "Shipping charged",
  cancellationFees: "Cancellation fees",
  processing: "Payment processing",
  losses: "Refunds and losses",
  suspense: "Suspense (to review)",
  opening: "Opening balance",
} as const;
export type Account = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];

/** Account kinds, for the report: where each account sits in the books. */
export const INCOME_ACCOUNTS: Account[] = [ACCOUNTS.sellerFees, ACCOUNTS.protection, ACCOUNTS.shipping, ACCOUNTS.cancellationFees];
export const COST_ACCOUNTS: Account[] = [ACCOUNTS.processing, ACCOUNTS.losses];

const dr = (account: Account, cents: number): JournalLine => ({ account, debit: cents, credit: 0 });
const cr = (account: Account, cents: number): JournalLine => ({ account, debit: 0, credit: cents });

/** Drops zero lines and turns negative amounts into the other side. */
export function tidy(lines: JournalLine[]): JournalLine[] {
  return lines
    .map((l) => {
      const net = l.debit - l.credit;
      return net >= 0 ? { account: l.account, debit: net, credit: 0 } : { account: l.account, debit: 0, credit: -net };
    })
    .filter((l) => l.debit !== 0 || l.credit !== 0);
}

export function isBalanced(lines: JournalLine[]) {
  const d = lines.reduce((s, l) => s + l.debit, 0);
  const c = lines.reduce((s, l) => s + l.credit, 0);
  return d === c && lines.every((l) => Number.isInteger(l.debit) && Number.isInteger(l.credit) && l.debit >= 0 && l.credit >= 0);
}

/** What a set of lines does to one account: debits minus credits. */
export function netOf(lines: JournalLine[], account: Account) {
  return lines.reduce((s, l) => (l.account === account ? s + l.debit - l.credit : s), 0);
}

export type Entry = {
  key: string;
  kind: string;
  dealId?: string | null;
  stripeId?: string | null;
  lines: JournalLine[];
  memo: string;
  occurredAt?: Date;
};

/**
 * Writes one entry, once. If the daily sync already booked the same Stripe
 * activity to Suspense (because Yabe's own record of it was late), a second
 * entry moves it from Suspense to the right accounts.
 */
export async function book(tx: Tx, e: Entry) {
  const lines = tidy(e.lines);
  if (!isBalanced(lines)) throw new Error(`Unbalanced books entry ${e.key}: ${JSON.stringify(lines)}`);
  const stripeCents = netOf(lines, ACCOUNTS.stripe);
  const [row] = await tx
    .insert(moneyEntry)
    .values({
      key: e.key,
      kind: e.kind,
      dealId: e.dealId ?? null,
      stripeId: e.stripeId ?? null,
      stripeCents,
      lines,
      memo: e.memo,
      occurredAt: e.occurredAt ?? new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: moneyEntry.id });
  if (row) return true;

  const [existing] = await tx.select().from(moneyEntry).where(eq(moneyEntry.key, e.key));
  if (existing?.kind !== "unmatched") return false; // already booked
  // Same Stripe movement, now explained: swap Suspense for the right accounts.
  const reclass = lines.map((l) => (l.account === ACCOUNTS.stripe ? { ...l, account: ACCOUNTS.suspense } : l));
  await tx
    .insert(moneyEntry)
    .values({
      key: `reclass:${e.key}`,
      kind: "reclass",
      dealId: e.dealId ?? null,
      stripeId: e.stripeId ?? null,
      stripeCents: 0,
      lines: tidy(reclass),
      memo: `Explained: ${e.memo}`,
      occurredAt: new Date(),
    })
    .onConflictDoNothing();
  await tx
    .update(moneyIssue)
    .set({ resolvedAt: new Date(), resolution: "Matched automatically once Yabe's own record arrived." })
    .where(and(eq(moneyIssue.key, `unmatched:${e.key}`), isNull(moneyIssue.resolvedAt)));
  return true;
}

/** Raises something for staff on the Money report (once per key). Returns whether it's new. */
export async function raiseIssue(tx: Tx | typeof db, key: string, message: string, refs: { dealId?: string | null; stripeId?: string | null } = {}) {
  const [row] = await tx
    .insert(moneyIssue)
    .values({ key, message, dealId: refs.dealId ?? null, stripeId: refs.stripeId ?? null })
    .onConflictDoNothing()
    .returning({ id: moneyIssue.id });
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// What the app books as things happen
// ---------------------------------------------------------------------------

/** The buyer paid: the money lands in Stripe, owed to the deal (and the state, for tax). */
export async function bookPayment(tx: Tx, a: { dealId: string; chargeId: string; totalCents: number; taxCents: number }) {
  return book(tx, {
    key: `payment:${a.chargeId}`,
    kind: "payment",
    dealId: a.dealId,
    stripeId: a.chargeId,
    lines: [dr(ACCOUNTS.stripe, a.totalCents), cr(ACCOUNTS.dealsInProgress, a.totalCents - a.taxCents), cr(ACCOUNTS.salesTax, a.taxCents)],
    memo: `Buyer paid ${formatMoney(a.totalCents)}${a.taxCents ? ` incl. ${formatMoney(a.taxCents)} sales tax` : ""}`,
  });
}

/** Money went back to the buyer, out of what the deal held (and its sales tax). */
export async function bookRefund(tx: Tx, a: { dealId: string; refundId: string; amountCents: number; taxCents: number; why: string }) {
  return book(tx, {
    key: `refund:${a.refundId}`,
    kind: "refund",
    dealId: a.dealId,
    stripeId: a.refundId,
    lines: [dr(ACCOUNTS.dealsInProgress, a.amountCents - a.taxCents), dr(ACCOUNTS.salesTax, a.taxCents), cr(ACCOUNTS.stripe, a.amountCents)],
    memo: `Refund to buyer, ${formatMoney(a.amountCents)} (${a.why})`,
  });
}

/**
 * Yabe took a seller's payout back after the buyer's bank won a chargeback: the
 * money returns to Yabe's Stripe balance and makes up part of that loss.
 */
export async function bookSellerClawback(tx: Tx, a: { dealId: string; reversalId: string; amountCents: number }) {
  return book(tx, {
    key: `reversal:${a.reversalId}`,
    kind: "seller_clawback",
    dealId: a.dealId,
    stripeId: a.reversalId,
    lines: [dr(ACCOUNTS.stripe, a.amountCents), cr(ACCOUNTS.losses, a.amountCents)],
    memo: `Seller's payout of ${formatMoney(a.amountCents)} taken back after a lost chargeback`,
  });
}

/**
 * A fee the seller owed (from `dealId`) was taken back from one of their earlier payouts.
 * A cancellation fee is income; a payout still owed after a lost chargeback makes up that loss.
 */
export async function bookSellerFeeReversal(tx: Tx, a: { dealId: string; reversalId: string; amountCents: number; clawback: boolean }) {
  return book(tx, {
    key: `reversal:${a.reversalId}`,
    kind: a.clawback ? "seller_clawback" : "seller_fee_reversal",
    dealId: a.dealId,
    stripeId: a.reversalId,
    lines: [dr(ACCOUNTS.stripe, a.amountCents), cr(a.clawback ? ACCOUNTS.losses : ACCOUNTS.cancellationFees, a.amountCents)],
    memo: a.clawback
      ? `${formatMoney(a.amountCents)} still owed after a lost chargeback, taken back from the seller's earlier payout`
      : `Cancellation fee of ${formatMoney(a.amountCents)} taken back from the seller's earlier payout`,
  });
}

/** What the books still hold for a deal in "Deals in progress". */
export async function heldForDeal(tx: Tx, dealId: string) {
  const rows = await tx.select({ lines: moneyEntry.lines }).from(moneyEntry).where(eq(moneyEntry.dealId, dealId));
  return {
    booked: rows.length > 0,
    cents: -rows.reduce((s, r) => s + netOf(r.lines, ACCOUNTS.dealsInProgress), 0),
  };
}

export type CloseSplit = {
  /** Sent to the seller's Stripe account. */
  transferId?: string | null;
  transferCents?: number;
  sellerFeeCents?: number;
  cancellationFeesCents?: number;
  /** The buyer's bank took the money back in a chargeback: what's left covers that loss. */
  chargebackLost?: boolean;
};

/**
 * The deal is over (seller paid, refunded, or ended by staff). Whatever the deal
 * still holds is split: the seller's transfer, then Yabe's income (seller fee,
 * cancellation fees, buyer protection, and the rest as shipping charged, which
 * includes a return label kept from a refund).
 */
export async function bookDealClosed(tx: Tx, dealId: string, split: CloseSplit, why: string) {
  const held = await heldForDeal(tx, dealId);
  if (!held.booked) {
    // Paid before the books started (test deals only): nothing to split.
    await raiseIssue(tx, `prebooks:${dealId}`, "A deal paid before the books started was finished. It isn't in the daily entry; check it by hand if it was real money.", { dealId });
    return false;
  }
  const [p] = await tx.select().from(payment).where(eq(payment.dealId, dealId)).orderBy(sql`${payment.status} = 'succeeded' desc`).limit(1);
  const transfer = split.transferCents ?? 0;
  const lines: JournalLine[] = [dr(ACCOUNTS.dealsInProgress, held.cents)];
  let left = held.cents;
  const take = (account: Account, cents: number) => {
    lines.push(cr(account, cents));
    left -= cents;
  };
  // If the Stripe sync already parked this transfer in Suspense (Yabe's own record
  // was late), the Stripe side is booked: clear Suspense instead.
  const parked = split.transferId
    ? (await tx.select({ kind: moneyEntry.kind }).from(moneyEntry).where(eq(moneyEntry.key, `transfer:${split.transferId}`)))[0]
    : undefined;
  if (split.chargebackLost) {
    take(ACCOUNTS.losses, held.cents);
  } else {
    take(parked?.kind === "unmatched" ? ACCOUNTS.suspense : ACCOUNTS.stripe, transfer);
    take(ACCOUNTS.sellerFees, split.sellerFeeCents ?? 0);
    take(ACCOUNTS.cancellationFees, split.cancellationFeesCents ?? 0);
    take(ACCOUNTS.protection, Math.max(0, Math.min(p?.protectionCents ?? 0, left)));
    if (left !== 0) take(ACCOUNTS.shipping, left);
  }
  if (left < 0 || lines.some((l) => l.credit < 0)) {
    await raiseIssue(
      tx,
      `overdrawn:${dealId}`,
      "When this deal finished, Yabe paid out more than the deal held. Check the refunds and payout on it.",
      { dealId },
    );
  }
  if (parked) {
    await tx
      .update(moneyIssue)
      .set({ resolvedAt: new Date(), resolution: "Matched automatically once Yabe's own record arrived." })
      .where(and(eq(moneyIssue.key, `unmatched:transfer:${split.transferId}`), isNull(moneyIssue.resolvedAt)));
  }
  return book(tx, {
    key: `close:${dealId}`,
    kind: "deal_closed",
    dealId,
    stripeId: split.transferId ?? null,
    lines,
    memo: why,
  });
}

// ---------------------------------------------------------------------------
// Days in Yabe's time zone (Texas)
// ---------------------------------------------------------------------------

export const BOOKS_TIME_ZONE = "America/Chicago";

/** "2026-12-10" for the day this moment falls on in Texas. */
export function bookDay(d: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: BOOKS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** The first moment of a Texas day, as a real time. */
export function dayStart(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  // Try both offsets Texas uses (CST -6, CDT -5) and keep the one that lands on the day's midnight.
  for (const offset of [6, 5]) {
    const t = new Date(Date.UTC(y, m - 1, d, offset));
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: BOOKS_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(t);
    if (bookDay(t) === day && Number(parts) === 0) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, 6));
}

export function addDays(day: string, n: number) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
