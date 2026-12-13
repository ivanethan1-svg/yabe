import "server-only";
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { deal, moneyEntry, moneyIssue, payment, shipment, type JournalLine } from "@/db/schema";
import { ACCOUNTS, addDays, bookDay, COST_ACCOUNTS, dayStart, INCOME_ACCOUNTS, type Account } from "./books";
import { DealError } from "./deals";
import { sellerPayout } from "./money";
import { ACTIVE_SELLER_MONTHLY_CENTS, SELLER_PAYOUT_FEE_FIXED_CENTS, SELLER_PAYOUT_FEE_RATE, STRIPE_CUSHION_CENTS } from "./rules";
import { booksStripeBalance, heldForOpenDeals, lastSync, openIssues, payoutSchedule, stripeBalance } from "./stripe-sync";

// The staff Money report: Yabe's books added up per day, the daily journal entry
// for Business Central, and the checks that the money chain has no gaps.

/**
 * Account numbers in Business Central. Suggested numbers: the bookkeeper can
 * replace them with BC's own by setting BC_ACCOUNT_NUMBERS in Vercel, e.g.
 * {"Stripe balance":"10150","Deals in progress":"21000"}.
 */
const DEFAULT_ACCOUNT_NO: Record<Account, string> = {
  [ACCOUNTS.bank]: "1000",
  [ACCOUNTS.stripe]: "1010",
  [ACCOUNTS.suspense]: "1090",
  [ACCOUNTS.dealsInProgress]: "2100",
  [ACCOUNTS.salesTax]: "2200",
  [ACCOUNTS.opening]: "3900",
  [ACCOUNTS.sellerFees]: "4000",
  [ACCOUNTS.protection]: "4010",
  [ACCOUNTS.shipping]: "4020",
  [ACCOUNTS.cancellationFees]: "4030",
  [ACCOUNTS.processing]: "5000",
  [ACCOUNTS.losses]: "5010",
};

export function accountNo(account: string) {
  let custom: Record<string, string> = {};
  try {
    custom = JSON.parse(process.env.BC_ACCOUNT_NUMBERS ?? "{}");
  } catch {
    custom = {};
  }
  return custom[account] ?? DEFAULT_ACCOUNT_NO[account as Account] ?? "";
}

/** Account order in the journal: money, owed, income, costs. */
const ORDER = Object.keys(DEFAULT_ACCOUNT_NO);

/** Adds up lines into one balanced set, one line per account. */
export function combine(lines: JournalLine[]): JournalLine[] {
  const net = new Map<string, number>();
  for (const l of lines) net.set(l.account, (net.get(l.account) ?? 0) + l.debit - l.credit);
  return [...net.entries()]
    .filter(([, n]) => n !== 0)
    .sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))
    .map(([account, n]) => ({ account, debit: Math.max(n, 0), credit: Math.max(-n, 0) }));
}

export type DayJournal = { day: string; lines: JournalLine[]; entries: number };

export type Range = { from: string; to: string };

/** Checks a "YYYY-MM-DD" range from a form or link; defaults to yesterday in Texas. */
export function parseRange(from?: string | null, to?: string | null): Range {
  const ok = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null);
  const yesterday = addDays(bookDay(new Date()), -1);
  const f = ok(from) ?? ok(to) ?? yesterday;
  let t = ok(to) ?? f;
  if (t < f) t = f;
  // Keep a report to about a year.
  if (dayStart(t).getTime() - dayStart(f).getTime() > 370 * 24 * 60 * 60 * 1000) t = addDays(f, 366);
  return { from: f, to: t };
}

export async function entriesIn(range: Range) {
  return db
    .select()
    .from(moneyEntry)
    .where(and(gte(moneyEntry.occurredAt, dayStart(range.from)), lt(moneyEntry.occurredAt, dayStart(addDays(range.to, 1)))))
    .orderBy(asc(moneyEntry.occurredAt), asc(moneyEntry.createdAt));
}

/** One journal entry per day, ready for Business Central. */
export function dailyJournals(entries: { occurredAt: Date; lines: JournalLine[] }[]): DayJournal[] {
  const byDay = new Map<string, { lines: JournalLine[]; entries: number }>();
  for (const e of entries) {
    const day = bookDay(e.occurredAt);
    const d = byDay.get(day) ?? { lines: [], entries: 0 };
    d.lines.push(...e.lines);
    d.entries++;
    byDay.set(day, d);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({ day, lines: combine(d.lines), entries: d.entries }));
}

const netFor = (lines: JournalLine[], account: string) => lines.reduce((s, l) => (l.account === account ? s + l.debit - l.credit : s), 0);

export async function moneyReport(range: Range) {
  const entries = await entriesIn(range);
  const all = entries.flatMap((e) => e.lines);
  const income = INCOME_ACCOUNTS.map((a) => ({ account: a, cents: -netFor(all, a) || 0 }));
  const costs = COST_ACCOUNTS.map((a) => ({ account: a, cents: netFor(all, a) }));
  const count = (kind: string) => entries.filter((e) => e.kind === kind);
  const payments = count("payment");
  const refunds = count("refund");
  const closed = count("deal_closed");
  const sum = (xs: typeof entries, f: (e: (typeof entries)[number]) => number) => xs.reduce((s, e) => s + f(e), 0);

  // Labels bought (paid to Shippo, booked from its bill, so not in the journal).
  const [labels] = await db
    .select({ cents: sql<number>`coalesce(sum(${shipment.labelCostCents}), 0)::int`, n: sql<number>`count(*)::int` })
    .from(shipment)
    // Only labels Yabe bought: a seller's own tracking number is a shipment too, but costs Yabe nothing.
    .where(and(gte(shipment.createdAt, dayStart(range.from)), lt(shipment.createdAt, dayStart(addDays(range.to, 1))), sql`${shipment.shippoTransactionId} is not null`));

  // Sales tax collected (minus refunded) by state.
  const dealIds = [...new Set(entries.map((e) => e.dealId).filter((x): x is string => Boolean(x)))];
  const states = dealIds.length
    ? await db.select({ dealId: payment.dealId, state: payment.taxState }).from(payment).where(and(inArray(payment.dealId, dealIds), sql`${payment.taxState} is not null`))
    : [];
  const stateOf = new Map(states.map((s) => [s.dealId, s.state ?? "?"]));
  const taxByState = new Map<string, number>();
  for (const e of entries) {
    const t = -netFor(e.lines, ACCOUNTS.salesTax);
    if (t === 0 || !e.dealId) continue;
    const st = stateOf.get(e.dealId) ?? "Unknown";
    taxByState.set(st, (taxByState.get(st) ?? 0) + t);
  }

  return {
    range,
    entries,
    journals: dailyJournals(entries),
    income,
    costs,
    totalIncome: income.reduce((s, x) => s + x.cents, 0),
    totalCosts: costs.reduce((s, x) => s + x.cents, 0),
    labels: { cents: labels.cents, count: labels.n },
    payments: { count: payments.length, cents: sum(payments, (e) => e.stripeCents) },
    refunds: { count: refunds.length, cents: -sum(refunds, (e) => e.stripeCents) },
    sellersPaid: { count: closed.filter((e) => e.stripeCents < 0).length, cents: -sum(closed, (e) => e.stripeCents) },
    taxByState: [...taxByState.entries()].sort(([a], [b]) => a.localeCompare(b)),
  };
}

// ---------------------------------------------------------------------------
// The money flow: what's in Stripe, whose it is, and what Yabe keeps
// ---------------------------------------------------------------------------

export type OpenDealMoney = { sellerId: string; priceCents: number; heldCents: number; taxCents: number };

export type FlowInput = {
  stripe: { available: number; pending: number; total: number };
  openDeals: OpenDealMoney[];
  /** Sales tax collected on every deal (minus refunds), from the books. */
  taxCollected: number;
  /** Shipping labels bought this month: Shippo bills these to Yabe's card, not Stripe. */
  labelsThisMonth: { cents: number; count: number };
  /** Sellers already paid this month (Stripe charges $2 each per month). */
  sellersPaidThisMonth: string[];
  /** What Stripe already held when Yabe's books started (old test money; $0 at launch). */
  openingCents?: number;
};

/**
 * Answers, in order: how much is in Stripe; how much of it is waiting for
 * sellers; how much is on open deals but not Yabe's yet (its fees and the
 * tax there); what's left for Yabe's bank, and how much of that can go today;
 * and what Yabe keeps once the costs still to come are paid.
 */
export function moneyFlow(f: FlowInput) {
  const forSellers = f.openDeals.reduce((s, d) => s + sellerPayout(d.priceCents), 0);
  const openHeld = f.openDeals.reduce((s, d) => s + d.heldCents, 0);
  const openTax = f.openDeals.reduce((s, d) => s + d.taxCents, 0);
  // On open deals: Yabe's fees and shipping (earned when the deal finishes, refunded if it falls through) and the tax.
  const notYetYabes = openHeld - forSellers;
  const opening = f.openingCents ?? 0;
  const yabes = f.stripe.total - openHeld - opening;
  const toBank = Math.max(0, yabes - STRIPE_CUSHION_CENTS);
  // What the daily payout can send today: only money Stripe has released.
  const today = Math.max(0, Math.min(toBank, f.stripe.available - Math.max(0, openHeld - f.stripe.pending) - STRIPE_CUSHION_CENTS));

  const finishedTax = Math.max(0, f.taxCollected - openTax);
  const payoutFees = f.openDeals.reduce((s, d) => s + Math.round(sellerPayout(d.priceCents) * SELLER_PAYOUT_FEE_RATE) + SELLER_PAYOUT_FEE_FIXED_CENTS, 0);
  const sellers = new Set([...f.sellersPaidThisMonth, ...f.openDeals.map((d) => d.sellerId)]);
  const monthlySellerFees = sellers.size * ACTIVE_SELLER_MONTHLY_CENTS;
  const costs = [
    { label: "Sales tax on finished deals, owed to Texas", cents: finishedTax, note: "Until you file. Wherever it sits, it isn't Yabe's." },
    { label: `Shipping labels this month (${f.labelsThisMonth.count})`, cents: f.labelsThisMonth.cents, note: "Shippo bills these to Yabe's card." },
    { label: `Stripe fees for paying sellers out (${f.openDeals.length})`, cents: payoutFees, note: "Estimate: 0.25% + 25¢ per payout." },
    { label: `Stripe's monthly fee per seller (${sellers.size})`, cents: monthlySellerFees, note: "Estimate: $2 per seller paid this month." },
  ];
  const totalCosts = costs.reduce((s, c) => s + c.cents, 0);
  return {
    inStripe: f.stripe,
    forSellers: { cents: forSellers, deals: f.openDeals.length },
    notYetYabes,
    opening,
    cushion: STRIPE_CUSHION_CENTS,
    toBank,
    toBankToday: today,
    costs,
    totalCosts,
    keeps: toBank - totalCosts,
    /** Stripe holds less than open deals need: refunds and seller payouts could fail. */
    shortfall: Math.max(0, openHeld - f.stripe.total),
  };
}

async function flowInput(stripe: FlowInput["stripe"]): Promise<FlowInput> {
  const open = await db
    .select({
      sellerId: deal.sellerId,
      priceCents: deal.priceCents,
      heldCents: sql<number>`(${payment.totalCents} - ${payment.refundedCents})::int`,
      taxCents: sql<number>`(${payment.taxCents} - ${payment.taxRefundedCents})::int`,
    })
    .from(payment)
    .innerJoin(deal, eq(deal.id, payment.dealId))
    .where(and(eq(payment.status, "succeeded"), isNull(payment.transferId), inArray(deal.stage, ["paid", "shipped", "delivered", "disputed", "returning"])));
  const monthStart = dayStart(`${bookDay(new Date()).slice(0, 8)}01`);
  const [labels] = await db
    .select({ cents: sql<number>`coalesce(sum(${shipment.labelCostCents}), 0)::int`, n: sql<number>`count(*)::int` })
    .from(shipment)
    .where(and(gte(shipment.createdAt, monthStart), sql`${shipment.shippoTransactionId} is not null`));
  const paid = await db
    .selectDistinct({ sellerId: deal.sellerId })
    .from(payment)
    .innerJoin(deal, eq(deal.id, payment.dealId))
    .where(and(sql`${payment.transferId} is not null`, gte(deal.completedAt, monthStart)));
  const [tax] = await db
    .select({ cents: sql<number>`coalesce(sum(${payment.taxCents} - ${payment.taxRefundedCents}), 0)::int` })
    .from(payment)
    .where(inArray(payment.status, ["succeeded", "refunded"]));
  const [opening] = await db.select({ cents: moneyEntry.stripeCents }).from(moneyEntry).where(eq(moneyEntry.key, "opening"));
  return { stripe, openDeals: open, openingCents: opening?.cents ?? 0, taxCollected: tax.cents, labelsThisMonth: { cents: labels.cents, count: labels.n }, sellersPaidThisMonth: paid.map((p) => p.sellerId) };
}

/** Where the money stands right now, and whether the chain adds up. */
export async function moneyNow() {
  const [totals] = await db
    .select({
      dip: sql<number>`coalesce(sum((l->>'credit')::int - (l->>'debit')::int) filter (where l->>'account' = ${ACCOUNTS.dealsInProgress}), 0)::int`,
      tax: sql<number>`coalesce(sum((l->>'credit')::int - (l->>'debit')::int) filter (where l->>'account' = ${ACCOUNTS.salesTax}), 0)::int`,
      suspense: sql<number>`coalesce(sum((l->>'debit')::int - (l->>'credit')::int) filter (where l->>'account' = ${ACCOUNTS.suspense}), 0)::int`,
    })
    .from(sql`${moneyEntry}, jsonb_array_elements(${moneyEntry.lines}) as l`);
  const [stripe, books, held, schedule, sync, issues] = await Promise.all([
    stripeBalance().catch(() => null),
    booksStripeBalance(),
    heldForOpenDeals(),
    payoutSchedule().catch(() => null),
    lastSync(),
    openIssues(),
  ]);
  const flow = stripe ? moneyFlow(await flowInput(stripe)) : null;
  // The books only match Stripe once the daily check has run (it sets the opening balance).
  const checked = Boolean(sync?.coveredTo);
  return {
    flow,
    /** null: not checked yet. true: the last check found the books and Stripe agree. */
    booksMatch: checked ? !issues.some((i) => i.key.startsWith("balance:")) : null,
    dealsInProgress: totals.dip,
    salesTaxOwed: totals.tax,
    suspense: totals.suspense,
    stripe,
    booksStripe: books,
    heldForOpenDeals: held,
    schedule,
    sync,
    issues,
  };
}

export async function resolveMoneyIssue(id: string, staffId: string, note: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DealError("That issue doesn't exist.");
  const [row] = await db
    .update(moneyIssue)
    .set({ resolvedAt: new Date(), resolvedById: staffId, resolution: note })
    .where(and(eq(moneyIssue.id, id), isNull(moneyIssue.resolvedAt)))
    .returning({ id: moneyIssue.id });
  if (!row) throw new DealError("That issue is already closed.");
}

// ---------------------------------------------------------------------------
// Spreadsheets
// ---------------------------------------------------------------------------

/** A spreadsheet cell: quoted, and text that a spreadsheet would run as a formula is defused. */
function cell(v: string | number) {
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
const toCsv = (rows: (string | number)[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
const dollars = (cents: number) => (cents === 0 ? "" : (cents / 100).toFixed(2));
const usDate = (day: string) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;

/**
 * The General Journal lines for Business Central: one balanced entry per day
 * (document number YABE-<date>). Paste into a General Journal with Edit in Excel.
 */
export function journalCsv(journals: DayJournal[]) {
  const rows: (string | number)[][] = [["Posting Date", "Document No.", "Account Type", "Account No.", "Account Name", "Description", "Debit Amount", "Credit Amount"]];
  for (const j of journals) {
    for (const l of j.lines) {
      rows.push([usDate(j.day), `YABE-${j.day.replaceAll("-", "")}`, "G/L Account", accountNo(l.account), l.account, `Yabe daily summary ${j.day} (${j.entries} events)`, dollars(l.debit), dollars(l.credit)]);
    }
  }
  return toCsv(rows);
}

/** The backup: every event behind the daily entries, line by line, with its deal. */
export function detailCsv(entries: { occurredAt: Date; kind: string; dealId: string | null; stripeId: string | null; memo: string; lines: JournalLine[] }[]) {
  const time = (d: Date) => d.toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
  const rows: (string | number)[][] = [["Date", "Time (Texas)", "Event", "Deal", "Stripe id", "Description", "Account No.", "Account Name", "Debit", "Credit"]];
  for (const e of entries) {
    for (const l of e.lines) {
      rows.push([usDate(bookDay(e.occurredAt)), time(e.occurredAt), e.kind, e.dealId ?? "", e.stripeId ?? "", e.memo, accountNo(l.account), l.account, dollars(l.debit), dollars(l.credit)]);
    }
  }
  return toCsv(rows);
}
