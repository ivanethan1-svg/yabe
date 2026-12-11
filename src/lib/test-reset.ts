import "server-only";
import { eq, isNotNull, sql } from "drizzle-orm";
import { del } from "@vercel/blob";
import { db } from "@/db";
import { message, user } from "@/db/schema";
import { DealError } from "./deals";
import { stripeIsLive } from "./mode";
import { getStripe } from "./stripe";

/**
 * Test mode only: wipes every listing, deal, chat (and its photos), payment,
 * shipping label record, problem report, cancellation fee, member report, queued
 * email, and Yabe's books and money checks, so the site starts clean like launch day.
 *
 * Kept: member accounts and sign-ins, staff access, settings (the AI switch),
 * the staff activity logs, and AI cost history. Sellers' payout setup is kept
 * unless Stripe no longer has their account (after Stripe's test data is deleted).
 *
 * Refuses with a live Stripe key: it can never touch real money or real orders.
 */
export async function resetTestData() {
  if (stripeIsLive()) throw new DealError("Yabe is using live Stripe, so test data can't be reset.");

  const photos = await db.select({ key: message.photoKey }).from(message).where(isNotNull(message.photoKey));
  // Deleted (not truncated) so the AI cost history and staff logs keep their rows; their links to cases just clear.
  await db.transaction(async (tx) => {
    for (const table of [
      "seller_charge_collection", "seller_charge", "shipment", "dispute", "payment", "message",
      "report", "report_case", "deal", "listing",
      "email_outbox", "money_entry", "money_issue", "money_sync", "stripe_event",
    ]) {
      await tx.execute(sql.raw(`delete from "${table}"`));
    }
  });
  // Photos are private files; remove them too (best effort: they can't be reached without their chat anyway).
  if (process.env.BLOB_READ_WRITE_TOKEN && photos.length) {
    await del(photos.map((p) => p.key!)).catch((e) => console.error("Couldn't delete some test photos", e));
  }

  // Sellers whose Stripe test account was deleted must set up payouts again.
  let payoutsCleared = 0;
  const sellers = await db.select({ id: user.id, acct: user.stripeAccountId }).from(user).where(isNotNull(user.stripeAccountId));
  for (const s of sellers) {
    try {
      await getStripe().v2.core.accounts.retrieve(s.acct!);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status !== 404 && status !== 403) throw e;
      await db.update(user).set({ stripeAccountId: null, payoutsEnabled: false, updatedAt: new Date() }).where(eq(user.id, s.id));
      payoutsCleared++;
    }
  }
  return { photos: photos.length, payoutsCleared };
}
