import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { deal, listing, moneyEntry, user } from "@/db/schema";
import { INCOME_ACCOUNTS } from "./books";

// The staff Overview's "How Yabe is doing": plain counts of what happened in the last 30 days
// next to the 30 days before. Each row counts events by the day they happened (a sale counts on
// the day the buyer paid), so the two periods are measured the same way and can be compared.

const DAY = 24 * 60 * 60 * 1000;
export const BUSINESS_DAYS = 30;

export type BusinessPeriod = {
  members: number;
  posts: number;
  dealsStarted: number;
  dealsPaid: number;
  /** Item prices of the deals paid (before shipping, fees and tax). */
  salesCents: number;
  dealsCompleted: number;
  /** What Yabe earned in its books: seller fees, buyer protection, shipping charged, cancellation fees. */
  incomeCents: number;
};

export async function businessNumbers(now = new Date()): Promise<{ current: BusinessPeriod; previous: BusinessPeriod }> {
  // The database keeps times as UTC without a zone, so compare against UTC written the same way.
  const utc = (t: number) => new Date(t).toISOString().replace("T", " ").replace("Z", "");
  const end = utc(now.getTime());
  const mid = utc(now.getTime() - BUSINESS_DAYS * DAY);
  const start = utc(now.getTime() - 2 * BUSINESS_DAYS * DAY);
  /** How many rows have this timestamp in the current (or the previous) period. */
  const n = (col: unknown, current: boolean) =>
    current
      ? sql<number>`count(*) filter (where ${col} >= ${mid}::timestamp and ${col} < ${end}::timestamp)::int`
      : sql<number>`count(*) filter (where ${col} >= ${start}::timestamp and ${col} < ${mid}::timestamp)::int`;
  const sales = (current: boolean) =>
    current
      ? sql<number>`coalesce(sum(${deal.priceCents}) filter (where ${deal.paidAt} >= ${mid}::timestamp and ${deal.paidAt} < ${end}::timestamp), 0)::int`
      : sql<number>`coalesce(sum(${deal.priceCents}) filter (where ${deal.paidAt} >= ${start}::timestamp and ${deal.paidAt} < ${mid}::timestamp), 0)::int`;
  const incomeAccounts = sql.join(INCOME_ACCOUNTS.map((a) => sql`${a}`), sql`, `);
  const income = (current: boolean) =>
    current
      ? sql<number>`coalesce(sum((l->>'credit')::int - (l->>'debit')::int) filter (where ${moneyEntry.occurredAt} >= ${mid}::timestamp), 0)::int`
      : sql<number>`coalesce(sum((l->>'credit')::int - (l->>'debit')::int) filter (where ${moneyEntry.occurredAt} < ${mid}::timestamp), 0)::int`;

  const [[members], [posts], [deals], [books]] = await Promise.all([
    db.select({ cur: n(user.createdAt, true), prev: n(user.createdAt, false) }).from(user),
    db.select({ cur: n(listing.createdAt, true), prev: n(listing.createdAt, false) }).from(listing),
    db
      .select({
        startedCur: n(deal.createdAt, true),
        startedPrev: n(deal.createdAt, false),
        paidCur: n(deal.paidAt, true),
        paidPrev: n(deal.paidAt, false),
        salesCur: sales(true),
        salesPrev: sales(false),
        doneCur: n(deal.completedAt, true),
        donePrev: n(deal.completedAt, false),
      })
      .from(deal),
    db
      .select({ cur: income(true), prev: income(false) })
      .from(sql`${moneyEntry}, jsonb_array_elements(${moneyEntry.lines}) as l`)
      .where(sql`l->>'account' in (${incomeAccounts}) and ${moneyEntry.occurredAt} >= ${start}::timestamp and ${moneyEntry.occurredAt} < ${end}::timestamp`),
  ]);
  return {
    current: { members: members.cur, posts: posts.cur, dealsStarted: deals.startedCur, dealsPaid: deals.paidCur, salesCents: deals.salesCur, dealsCompleted: deals.doneCur, incomeCents: books.cur },
    previous: { members: members.prev, posts: posts.prev, dealsStarted: deals.startedPrev, dealsPaid: deals.paidPrev, salesCents: deals.salesPrev, dealsCompleted: deals.donePrev, incomeCents: books.prev },
  };
}
