import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { deal, moneyEntry, moneyIssue, moneySync, payment, type JournalLine } from "@/db/schema";
import { ACCOUNTS, book, bookDay, heldForDeal, raiseIssue, type Account } from "./books";
import { emailAdmins } from "./email";
import { formatMoney } from "./money";
import { MIN_BANK_PAYOUT_CENTS, STRIPE_CUSHION_CENTS, SYNC_SETTLE_MINUTES } from "./rules";
import { getStripe } from "./stripe";

// Once a day Yabe reads every movement in its Stripe balance and checks it
// against its own books, both ways:
// - every card payment, refund and seller transfer in Stripe must match one
//   Yabe recorded, to the cent (anything else is parked in Suspense and staff
//   are told: a refund made from the Stripe dashboard, a payment no deal knows);
// - Stripe's own fees, chargebacks and deposits to Yabe's bank are booked from
//   Stripe's figures, since Stripe is the record of those;
// - Yabe's books must add up to Stripe's actual balance.

const OPEN_STAGES = ["paid", "shipped", "delivered", "disputed", "returning"] as const;

type Bt = Stripe.BalanceTransaction;
const sourceId = (bt: Bt) => (typeof bt.source === "string" ? bt.source : (bt.source?.id ?? null));
const isCharge = (bt: Bt) => bt.type === "charge" || bt.type === "payment";
const isRefund = (bt: Bt) => bt.type === "refund" || bt.type === "payment_refund";
const isTransfer = (bt: Bt) => bt.type === "transfer";
/** Money taken back from a seller's account (a transfer reversal). */
const isReversal = (bt: Bt) => bt.type === "transfer_refund";

/** The key Yabe's own record of this movement would have. Null when only Stripe records it. */
function appKey(bt: Bt) {
  const src = sourceId(bt);
  if (!src) return null;
  if (isCharge(bt)) return `payment:${src}`;
  if (isRefund(bt)) return `refund:${src}`;
  if (isTransfer(bt)) return `transfer:${src}`;
  // Yabe takes a payout back after a lost chargeback; anything else that reverses a
  // transfer is booked from Stripe's figures below.
  if (isReversal(bt) && src?.startsWith("trr_")) return `reversal:${src}`;
  return null;
}

/** Where the other side of a Stripe-only movement goes, and whether a person should look at it. */
function stripeOnly(bt: Bt): { account: Account; kind: string; issue?: string } {
  const amount = formatMoney(Math.abs(bt.amount));
  switch (bt.type) {
    case "payout":
      return { account: ACCOUNTS.bank, kind: "bank_payout" };
    case "payout_cancel":
    case "payout_failure":
      return { account: ACCOUNTS.bank, kind: "bank_payout_failed", issue: `A ${amount} payout to Yabe's bank failed and came back to Stripe. Check the bank details in Stripe.` };
    case "adjustment":
      if (bt.reporting_category === "dispute" || bt.reporting_category === "dispute_reversal") {
        return { account: ACCOUNTS.losses, kind: bt.amount < 0 ? "chargeback" : "chargeback_won" };
      }
      return { account: ACCOUNTS.suspense, kind: "other", issue: `Stripe made a ${amount} adjustment (${bt.description ?? bt.reporting_category}). Ask the bookkeeper where it belongs.` };
    case "transfer_refund":
    case "transfer_cancel":
    case "transfer_failure":
      return { account: ACCOUNTS.losses, kind: "transfer_reversal", issue: `A ${amount} seller transfer came back to Yabe (${bt.type.replace("_", " ")}). Check whether the seller still needs paying.` };
    case "refund_failure":
    case "payment_failure_refund":
      return { account: ACCOUNTS.suspense, kind: "refund_failed", issue: `A ${amount} refund to a buyer failed and the money came back to Stripe. The buyer hasn't been paid back: contact them.` };
    default:
      if (bt.type.includes("fee") || bt.reporting_category === "fee") return { account: ACCOUNTS.processing, kind: "stripe_fee" };
      return { account: ACCOUNTS.suspense, kind: "other", issue: `Stripe shows a ${amount} "${bt.type}" movement Yabe doesn't know how to book. Ask the bookkeeper where it belongs.` };
  }
}

const line = (account: Account, debit: number): JournalLine => ({ account, debit, credit: 0 });

/** Total USD in Yabe's Stripe balance (available + pending + held for connected accounts). */
async function stripeBalance() {
  const b = await getStripe().balance.retrieve();
  const sum = (xs: { amount: number; currency: string }[] | undefined) =>
    (xs ?? []).filter((x) => x.currency === "usd").reduce((s, x) => s + x.amount, 0);
  return { available: sum(b.available), pending: sum(b.pending), reserved: sum(b.connect_reserved), total: sum(b.available) + sum(b.pending) + sum(b.connect_reserved) };
}

/** What Yabe's books say is in Stripe. */
async function booksStripeBalance() {
  const [r] = await db.select({ cents: sql<number>`coalesce(sum(${moneyEntry.stripeCents}), 0)::int` }).from(moneyEntry);
  return r.cents;
}

/** Everything open deals hold in Stripe for buyers and sellers (with their sales tax). */
export async function heldForOpenDeals() {
  const [r] = await db
    .select({ cents: sql<number>`coalesce(sum(${payment.totalCents} - ${payment.refundedCents}), 0)::int` })
    .from(payment)
    .innerJoin(deal, eq(deal.id, payment.dealId))
    .where(and(eq(payment.status, "succeeded"), isNull(payment.transferId), inArray(deal.stage, [...OPEN_STAGES])));
  return r.cents;
}

export type SyncResult = { recorded: number; checked: number; newIssues: number; difference: number; coveredTo: Date };

/** Reads Stripe's balance history since the last run, books what's missing, and checks the rest. */
export async function syncStripe(now = new Date()): Promise<SyncResult> {
  const [run] = await db.insert(moneySync).values({ startedAt: now }).returning();
  try {
    const result = await runSync(now);
    await db
      .update(moneySync)
      .set({ finishedAt: new Date(), coveredTo: result.coveredTo, recorded: result.recorded, issues: result.newIssues })
      .where(eq(moneySync.id, run.id));
    return result;
  } catch (e) {
    await db.update(moneySync).set({ finishedAt: new Date(), error: e instanceof Error ? e.message : String(e) }).where(eq(moneySync.id, run.id));
    throw e;
  }
}

async function runSync(now: Date): Promise<SyncResult> {
  const stripe = getStripe();
  const coveredTo = new Date(now.getTime() - SYNC_SETTLE_MINUTES * 60 * 1000);
  const [last] = await db
    .select({ coveredTo: moneySync.coveredTo })
    .from(moneySync)
    .where(and(isNotNull(moneySync.coveredTo), isNull(moneySync.error)))
    .orderBy(desc(moneySync.coveredTo))
    .limit(1);
  const [first] = await db.select({ at: sql<Date | null>`min(${moneyEntry.occurredAt})` }).from(moneyEntry);
  const firstAt = first?.at ? new Date(first.at) : null;
  const [opening] = await db.select({ at: moneyEntry.occurredAt }).from(moneyEntry).where(eq(moneyEntry.key, "opening"));
  // The first run starts where the books start; later runs overlap the last by an hour (booking twice is
  // impossible), but never reach back before the books started: that money is in the opening balance.
  const from = last?.coveredTo
    ? new Date(Math.max(last.coveredTo.getTime() - 60 * 60 * 1000, opening?.at.getTime() ?? 0))
    : new Date(Math.min(firstAt?.getTime() ?? coveredTo.getTime(), coveredTo.getTime()) - 60 * 1000);

  const bts: Bt[] = [];
  for await (const bt of stripe.balanceTransactions.list({ created: { gte: Math.floor(from.getTime() / 1000) }, limit: 100 })) {
    if (bt.currency === "usd") bts.push(bt);
  }
  const settled = bts.filter((bt) => bt.created * 1000 <= coveredTo.getTime());
  const recent = bts.filter((bt) => bt.created * 1000 > coveredTo.getTime());

  // What the books already have for these movements.
  const keys = new Set<string>();
  const byKey = new Map<string, typeof moneyEntry.$inferSelect>();
  const ids = bts.flatMap((bt) => [sourceId(bt), bt.id].filter((x): x is string => Boolean(x)));
  const candidates = bts.flatMap((bt) => [appKey(bt), `fee:${bt.id}`, `bt:${bt.id}`].filter((x): x is string => Boolean(x)));
  const known = [
    ...(candidates.length ? await db.select().from(moneyEntry).where(inArray(moneyEntry.key, candidates)) : []),
    ...(ids.length ? await db.select().from(moneyEntry).where(inArray(moneyEntry.stripeId, ids)) : []),
  ];
  for (const e of known) {
    byKey.set(e.key, e);
    keys.add(e.key);
  }
  /** Yabe's own entry for a payment, refund or transfer: by key, or a finished deal that names the transfer. */
  const ownEntry = (bt: Bt) => {
    const k = appKey(bt);
    if (!k) return undefined;
    if (byKey.has(k)) return byKey.get(k);
    const src = sourceId(bt);
    return isTransfer(bt) ? known.find((e) => e.stripeId === src && e.kind === "deal_closed") : undefined;
  };

  let recorded = 0;
  let newIssues = 0;
  const issue = async (key: string, message: string, refs: { dealId?: string | null; stripeId?: string | null } = {}) => {
    if (await raiseIssue(db, key, message, refs)) newIssues++;
  };

  for (const bt of settled) {
    const at = new Date(bt.created * 1000);
    const src = sourceId(bt);
    const k = appKey(bt);
    await db.transaction(async (tx) => {
      if (k) {
        const own = ownEntry(bt);
        if (!own) {
          // Stripe moved money Yabe has no record of: park it in Suspense and tell staff.
          const what = isCharge(bt)
            ? `A ${formatMoney(bt.amount)} card payment arrived in Stripe that no Yabe deal recorded.`
            : isRefund(bt)
              ? `A ${formatMoney(-bt.amount)} refund was made in Stripe that Yabe didn't make (for example from the Stripe dashboard). The buyer has the money: settle the deal in Yabe by hand so the seller isn't paid too.`
              : isReversal(bt)
                ? `${formatMoney(bt.amount)} came back from a seller's account (a transfer reversal) that Yabe didn't make, for example from the Stripe dashboard. Check whether the seller still needs paying.`
                : `A ${formatMoney(-bt.amount)} transfer to a seller left Stripe that no Yabe deal recorded.`;
          if (await book(tx, { key: k, kind: "unmatched", stripeId: src, lines: [line(ACCOUNTS.stripe, bt.amount), line(ACCOUNTS.suspense, -bt.amount)], memo: what, occurredAt: at })) recorded++;
          if (await raiseIssue(tx, `unmatched:${k}`, what, { stripeId: src })) newIssues++;
        } else if (own.kind !== "unmatched" && own.stripeCents !== bt.amount) {
          if (
            await raiseIssue(
              tx,
              `amount:${k}`,
              `Stripe and Yabe disagree on an amount: Stripe moved ${formatMoney(bt.amount)}, Yabe recorded ${formatMoney(own.stripeCents)}.`,
              { dealId: own.dealId, stripeId: src },
            )
          )
            newIssues++;
        }
        if (bt.fee !== 0) {
          // Stripe's card fee on a payment (or a fee on a refund or transfer).
          const booked = await book(tx, {
            key: `fee:${bt.id}`,
            kind: "card_fee",
            dealId: own?.dealId ?? null,
            stripeId: bt.id,
            lines: [line(ACCOUNTS.processing, bt.fee), line(ACCOUNTS.stripe, -bt.fee)],
            memo: `Stripe fee on ${bt.type} ${src ?? bt.id}`,
            occurredAt: at,
          });
          if (booked) recorded++;
          if (booked && isCharge(bt) && src) {
            await tx.update(payment).set({ stripeFeeCents: bt.fee }).where(and(eq(payment.chargeId, src), isNull(payment.stripeFeeCents)));
          }
        }
        return;
      }
      if (byKey.has(`bt:${bt.id}`)) return;
      const where = stripeOnly(bt);
      const lines = [line(ACCOUNTS.stripe, bt.net), line(where.account, -bt.amount), line(ACCOUNTS.processing, bt.fee)];
      if (await book(tx, { key: `bt:${bt.id}`, kind: where.kind, stripeId: src ?? bt.id, lines, memo: bt.description ?? bt.type, occurredAt: at })) {
        recorded++;
        if (where.issue && (await raiseIssue(tx, `bt:${bt.id}`, where.issue, { stripeId: src ?? bt.id }))) newIssues++;
      }
    });
  }

  // The other way round: everything Yabe says it did in Stripe must be there.
  const sources = new Set(bts.map(sourceId).filter(Boolean));
  const own = await db
    .select()
    .from(moneyEntry)
    .where(and(inArray(moneyEntry.kind, ["payment", "refund", "deal_closed", "seller_clawback", "seller_fee_reversal"]), gte(moneyEntry.occurredAt, from), lte(moneyEntry.occurredAt, coveredTo)));
  for (const e of own) {
    if (!e.stripeId || e.stripeCents === 0) continue;
    if (!sources.has(e.stripeId)) {
      await issue(`missing:${e.key}`, `Yabe recorded a ${formatMoney(Math.abs(e.stripeCents))} ${e.kind === "payment" ? "payment" : e.kind === "refund" ? "refund" : e.kind === "seller_clawback" || e.kind === "seller_fee_reversal" ? "payout taken back from a seller" : "seller transfer"} that Stripe doesn't show.`, {
        dealId: e.dealId,
        stripeId: e.stripeId,
      });
    }
  }

  // Finished deals must not still hold money in the books.
  const touched = [...new Set(known.map((e) => e.dealId).concat(own.map((e) => e.dealId)).filter((x): x is string => Boolean(x)))];
  if (touched.length) {
    const finished = await db.select({ id: deal.id, stage: deal.stage }).from(deal).where(inArray(deal.id, touched));
    for (const d of finished) {
      if (!["completed", "refunded", "cancelled"].includes(d.stage)) continue;
      const held = await db.transaction((tx) => heldForDeal(tx, d.id));
      if (held.booked && held.cents !== 0) {
        await issue(`held:${d.id}`, `This deal is finished but the books still show ${formatMoney(held.cents)} in Deals in progress for it.`, { dealId: d.id });
      }
    }
  }

  // Finally, Yabe's books must add up to Stripe's real balance.
  const balance = await stripeBalance();
  const notYetBooked = recent.reduce((s, bt) => {
    const k = appKey(bt) ?? `bt:${bt.id}`;
    const mainBooked = keys.has(k) || Boolean(ownEntry(bt));
    const feeBooked = keys.has(`fee:${bt.id}`) || !appKey(bt);
    return s + (mainBooked ? 0 : appKey(bt) ? bt.amount : bt.net) + (feeBooked ? 0 : -bt.fee);
  }, 0);
  let books = await booksStripeBalance();
  const hasOpening = (await db.select({ id: moneyEntry.id }).from(moneyEntry).where(eq(moneyEntry.key, "opening"))).length > 0;
  if (!hasOpening) {
    // Whatever was in Stripe before the books started (test-mode history, or zero at launch).
    const opening = balance.total - notYetBooked - books;
    await db.transaction((tx) =>
      book(tx, {
        key: "opening",
        kind: "opening",
        lines: [line(ACCOUNTS.stripe, opening), line(ACCOUNTS.opening, -opening)],
        memo: "What Stripe held when Yabe's books started",
        occurredAt: from,
      }),
    );
    books += opening;
  }
  const difference = balance.total - notYetBooked - books;
  if (difference !== 0) {
    await issue(
      `balance:${bookDay(now)}`,
      `Stripe holds ${formatMoney(balance.total - notYetBooked)} but Yabe's books say ${formatMoney(books)} (off by ${formatMoney(difference)}). ` +
        "If the other issues don't explain it, something moved in Stripe that Yabe didn't see.",
    );
  }
  return { recorded, checked: settled.length, newIssues, difference, coveredTo };
}

// ---------------------------------------------------------------------------
// Paying Yabe's own share to its bank
// ---------------------------------------------------------------------------

export async function payoutSchedule() {
  const s = await getStripe().balanceSettings.retrieve();
  const p = s.payments?.payouts;
  return { interval: p?.schedule?.interval ?? "unknown", status: p?.status ?? "unknown" };
}

/**
 * Sends Yabe's own money to its bank, and never the money open deals hold.
 * Stripe's automatic payouts would sweep everything, sellers' held money included,
 * so Yabe's payouts must be set to manual in Stripe and made here instead.
 */
export async function payYabeShare(now = new Date()) {
  const schedule = await payoutSchedule();
  // The daily settings check raises (and later closes) the issue for this; here Yabe just doesn't pay.
  if (schedule.interval !== "manual") return { paid: 0, skipped: `schedule is ${schedule.interval}` };
  // Older runs raised one issue per day for this; close them now that it's fixed.
  await db
    .update(moneyIssue)
    .set({ resolvedAt: now, resolution: "Fixed: Stripe payouts are manual now." })
    .where(and(sql`${moneyIssue.key} like 'schedule:%'`, isNull(moneyIssue.resolvedAt)));
  if (schedule.status !== "enabled") return { paid: 0, skipped: `Stripe payouts are ${schedule.status} (no bank account yet?)` };
  const balance = await stripeBalance();
  const held = await heldForOpenDeals();
  // Money still pending in Stripe counts toward what deals hold; the rest must stay available.
  const safe = balance.available - Math.max(0, held - balance.pending) - STRIPE_CUSHION_CENTS;
  if (safe < MIN_BANK_PAYOUT_CENTS) return { paid: 0, skipped: `only ${formatMoney(Math.max(0, safe))} is Yabe's to send` };
  try {
    const p = await getStripe().payouts.create(
      { amount: safe, currency: "usd", description: "Yabe earnings", metadata: { yabe: "daily-share", day: bookDay(now) } },
      { idempotencyKey: `yabe-share-${bookDay(now)}` },
    );
    return { paid: p.amount, payoutId: p.id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/idempotent/i.test(msg)) return { paid: 0, skipped: "already paid out today" };
    await raiseIssue(db, `payout-error:${bookDay(now)}`, `Yabe couldn't send its ${formatMoney(safe)} share to the bank: ${msg}`);
    return { paid: 0, skipped: msg };
  }
}

/** Emails staff when the checks found something new. */
export async function emailNewIssues(count: number) {
  if (count <= 0) return;
  await db.transaction((tx) =>
    emailAdmins(
      tx,
      `Money check: ${count} new thing${count === 1 ? "" : "s"} to look at`,
      "Yabe's daily check of its books against Stripe found something a person should look at. The Money page lists each one.",
      { href: "/admin/money", label: "Open the Money page" },
      // The books are the bookkeeper's job, not support's.
      ["owner", "books"],
    ),
  );
}

export async function openIssues() {
  return db.select().from(moneyIssue).where(isNull(moneyIssue.resolvedAt)).orderBy(desc(moneyIssue.foundAt));
}

export async function lastSync() {
  const [s] = await db.select().from(moneySync).orderBy(desc(moneySync.id)).limit(1);
  return s ?? null;
}

export { stripeBalance, booksStripeBalance };
