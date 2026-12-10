import { releaseDuePayouts } from "@/lib/payments";

/**
 * Pays sellers whose 3-day problem window has passed. Vercel Cron calls this
 * once a day (see vercel.json; the free Vercel plan allows daily jobs) with the CRON_SECRET as a bearer token.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  return Response.json(await releaseDuePayouts());
}
