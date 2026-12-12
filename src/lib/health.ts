import "server-only";
import { and, count, gte, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { emailOutbox, sellerCharge, stripeEvent } from "@/db/schema";
import { emailConfigured } from "@/lib/email";
import { stripeIsLive } from "@/lib/mode";
import { settingsCheck } from "@/lib/settings-check";
import { lastSync } from "@/lib/stripe-sync";
import { testToolsOn } from "@/lib/test-tools";
import { STALE_SELLER_CHARGE_DAYS } from "@/lib/rules";

export type Check = { label: string; ok: boolean; detail: string };

const HOUR = 60 * 60 * 1000;

/**
 * The Staff page's "System check": the things that fail quietly. Each line is either fine or says
 * what to do. The outside settings (Stripe, Shippo, Vercel) are asked live, each with a short
 * time limit, so a setting fixed a minute ago shows as fixed and a slow service can't hang the page.
 */
export async function systemCheck(now = new Date()): Promise<Check[]> {
  const checks: Check[] = [];
  const outside = settingsCheck();

  // The daily job writes a books-check row each run, so its newest row is the job's heartbeat.
  const sync = await lastSync();
  const ranAt = sync?.finishedAt ?? sync?.startedAt ?? null;
  if (!ranAt) {
    checks.push({ label: "Daily job", ok: false, detail: "Hasn't run yet. Vercel runs it once a day around 8-9 AM Central." });
  } else {
    const hours = Math.floor((now.getTime() - ranAt.getTime()) / HOUR);
    const late = hours > 26;
    checks.push({
      label: "Daily job",
      ok: !late && !sync?.error,
      detail: late
        ? `Last ran ${hours} hours ago. It should run every day: check Vercel > Settings > Cron Jobs.`
        : sync?.error
          ? `Ran ${hours} hours ago, but the books check failed: ${sync.error.slice(0, 200)}`
          : `Ran ${hours} hours ago.`,
    });
  }

  const [stuckEmails] = await db
    .select({ n: count() })
    .from(emailOutbox)
    .where(and(isNull(emailOutbox.sentAt), gte(emailOutbox.attempts, 5)));
  checks.push({
    label: "Emails",
    ok: emailConfigured() && stuckEmails.n === 0,
    detail: !emailConfigured()
      ? "Off: RESEND_API_KEY or EMAIL_FROM is missing, so nobody gets emails."
      : stuckEmails.n > 0
        ? `${stuckEmails.n} email(s) gave up after 5 tries. Check Resend's dashboard (domain still verified? key still valid?).`
        : "Sending.",
  });

  const [failedEvents] = await db
    .select({ n: count() })
    .from(stripeEvent)
    .where(and(isNull(stripeEvent.processedAt), lt(stripeEvent.receivedAt, new Date(now.getTime() - HOUR))));
  checks.push({
    label: "Stripe messages",
    ok: failedEvents.n === 0,
    detail:
      failedEvents.n > 0
        ? `${failedEvents.n} message(s) from Stripe failed for over an hour. Stripe keeps retrying for 3 days; the daily books check catches any money they miss.`
        : "All handled.",
  });

  // Fees the daily job couldn't take from a new payout or back from earlier ones.
  const [staleFees] = await db
    .select({ n: count() })
    .from(sellerCharge)
    .where(
      and(
        isNull(sellerCharge.settledAt),
        isNull(sellerCharge.waivedAt),
        lt(sellerCharge.createdAt, new Date(now.getTime() - (STALE_SELLER_CHARGE_DAYS + 1) * 24 * HOUR)),
      ),
    );
  checks.push({
    label: "Seller fees owed",
    ok: staleFees.n === 0,
    detail:
      staleFees.n > 0
        ? `${staleFees.n} fee(s) sellers owe are over ${STALE_SELLER_CHARGE_DAYS} days old and Stripe couldn't take them back. See the Money page's issues: contact the seller, pull it in Stripe, or waive it.`
        : "None overdue.",
  });

  const live = stripeIsLive();
  const shippoKey = process.env.SHIPPO_API_KEY ?? "";
  const shippoTest = shippoKey.startsWith("shippo_test_");
  checks.push({
    label: "Mode",
    ok: !live || (!testToolsOn() && (!shippoKey || !shippoTest)),
    detail: [
      `Stripe ${live ? "LIVE (real money)" : "test"}`,
      `Shippo ${!shippoKey ? "off (sellers type tracking)" : shippoTest ? "test" : "live"}`,
      `test buttons ${testToolsOn() ? "on" : "off"}`,
      `site password ${process.env.SITE_PASSWORD ? "on" : "off"}`,
      live && shippoTest ? "PROBLEM: live Stripe needs a live Shippo key" : "",
    ]
      .filter(Boolean)
      .join(" · "),
  });

  for (const c of await outside) checks.push({ label: c.label, ok: c.ok, detail: c.detail });
  return checks;
}
