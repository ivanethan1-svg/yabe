import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { emailAdmins, flushEmails } from "@/lib/email";
import { settleEndedBidding } from "@/lib/bids";
import { clearStalePending } from "@/lib/moderation";
import { runDailyJobs } from "@/lib/payments";
import { forgetOldAttempts } from "@/lib/rate-limit";
import { alertRepeatTrouble } from "@/lib/returns";
import { raiseSettingIssues, settingsCheck } from "@/lib/settings-check";
import { emailNewIssues, payYabeShare, syncStripe } from "@/lib/stripe-sync";

/**
 * The daily job: cancels deals not paid within 48 hours, refunds deals not
 * shipped within 5 business days, sends unconfirmed pickups to staff,
 * re-checks tracking (and flags lost packages), and pays sellers whose 3-day
 * problem window has passed. Then the money: sends Yabe's own share of the
 * Stripe balance to its bank (never what open deals hold), and checks the books
 * against Stripe, emailing staff about anything new.
 * Vercel Cron calls this once a day (see vercel.json) with CRON_SECRET as a bearer token.
 * It also reminds buyers to pick a winning bid, closes bid posts nobody picked, and sends any emails that failed to go out earlier.
 */
// The most Vercel allows on the Hobby plan; the job normally takes seconds.
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Each step runs even if another fails. A failure shows in the response and the logs, makes
  // the run count as failed in Vercel, and is emailed to staff so a person hears about it.
  const problems: string[] = [];
  const step = async <T,>(name: string, run: () => Promise<T>) => {
    try {
      return await run();
    } catch (e) {
      console.error(`Daily ${name} failed`, e);
      const message = e instanceof Error ? e.message : String(e);
      problems.push(`${name}: ${message.slice(0, 300)}`);
      return { error: message };
    }
  };
  const result = await step("deal jobs", () => runDailyJobs());
  if ("failed" in result && result.failed.length > 0) {
    problems.push(`deal jobs: ${result.failed.length} deal(s) failed (${result.failed.slice(0, 10).join(", ")})`);
  }
  await step("stale post checks", () => clearStalePending());
  // Posts that took bids: remind buyers to pick a bid, close the ones nobody picked in time.
  const bidding = await step("bidding", () => settleEndedBidding());
  if ("failed" in bidding && bidding.failed.length > 0) {
    problems.push(`bidding: ${bidding.failed.length} post(s) failed (${bidding.failed.slice(0, 10).join(", ")})`);
  }
  // Members who reached 2 returns or chargebacks in 90 days: staff hear about each once.
  await step("repeat-trouble alert", () => alertRepeatTrouble());
  const bankPayout = await step("bank payout", () => payYabeShare());
  // Settings in Stripe, Shippo and Vercel that would quietly do the wrong thing if set wrong.
  const settings = await step("settings check", async () => {
    const checks = await settingsCheck();
    const newIssues = await raiseSettingIssues(checks);
    await emailNewIssues(newIssues);
    return { failing: checks.filter((c) => !c.ok).map((c) => c.label), newIssues };
  });
  const books = await step("books check", async () => {
    const r = await syncStripe();
    await emailNewIssues(r.newIssues);
    return r;
  });
  if (problems.length > 0) {
    await step("problem email", () =>
      db.transaction((tx) =>
        emailAdmins(
          tx,
          "Yabe's daily job had a problem",
          `The daily job (payouts, refunds, tracking, books) ran with problems:\n\n${problems.map((p) => `• ${p}`).join("\n\n")}\n\nIt tries again tomorrow. The details are in Vercel's logs (Logs, filter by /api/cron).`,
          { href: "/admin", label: "Open the Staff page" },
        ),
      ),
    );
  }
  await step("tidy-up", () => forgetOldAttempts());
  const emails = await step("emails", () => flushEmails(200));
  return Response.json(
    { ok: problems.length === 0, problems, ...result, bidding, bankPayout, settings, books, emailsSent: "sent" in emails ? emails.sent : 0 },
    { status: problems.length === 0 ? 200 : 500 },
  );
}
