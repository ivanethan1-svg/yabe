import { timingSafeEqual } from "node:crypto";
import { flushEmails } from "@/lib/email";
import { clearStalePending } from "@/lib/moderation";
import { runDailyJobs } from "@/lib/payments";
import { emailNewIssues, payYabeShare, syncStripe } from "@/lib/stripe-sync";

/**
 * The daily job: cancels deals not paid within 48 hours, refunds deals not
 * shipped within 5 business days, counts unconfirmed pickups as picked up,
 * re-checks tracking (and flags lost packages), and pays sellers whose 3-day
 * problem window has passed. Then the money: sends Yabe's own share of the
 * Stripe balance to its bank (never what open deals hold), and checks the books
 * against Stripe, emailing staff about anything new.
 * Vercel Cron calls this once a day (see vercel.json) with CRON_SECRET as a bearer token.
 * It also sends any emails that failed to go out earlier.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await runDailyJobs();
  await clearStalePending();
  // Each money step runs even if another fails; a failure shows in the response and the logs.
  const step = async <T,>(name: string, run: () => Promise<T>) => {
    try {
      return await run();
    } catch (e) {
      console.error(`Daily ${name} failed`, e);
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };
  const bankPayout = await step("bank payout", () => payYabeShare());
  const books = await step("books check", async () => {
    const r = await syncStripe();
    await emailNewIssues(r.newIssues);
    return r;
  });
  const emails = await flushEmails(200);
  return Response.json({ ...result, bankPayout, books, emailsSent: emails.sent });
}
