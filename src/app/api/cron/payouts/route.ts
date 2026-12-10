import { flushEmails } from "@/lib/email";
import { clearStalePending } from "@/lib/moderation";
import { runDailyJobs } from "@/lib/payments";

/**
 * The daily job: cancels deals not paid within 48 hours, refunds deals not
 * shipped within 5 business days, counts unconfirmed pickups as picked up,
 * re-checks tracking (and flags lost packages), and pays sellers whose 3-day
 * problem window has passed. Vercel Cron calls this
 * once a day (see vercel.json; the free Vercel plan allows daily jobs) with the CRON_SECRET as a bearer token.
 * It also sends any emails that failed to go out earlier.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await runDailyJobs();
  await clearStalePending();
  const emails = await flushEmails(200);
  return Response.json({ ...result, emailsSent: emails.sent });
}
