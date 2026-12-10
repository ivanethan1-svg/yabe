import { timingSafeEqual } from "node:crypto";
import { flushEmailsSoon } from "@/lib/email";
import { onTrackingUpdate } from "@/lib/payments";

/**
 * Shippo calls this when tracking changes. Register it in Shippo as
 * https://<site>/api/shippo/webhook?token=<SHIPPO_WEBHOOK_TOKEN> for the
 * track_updated event. The body isn't trusted: Yabe re-reads the status from Shippo.
 */
export async function POST(req: Request) {
  const expected = process.env.SHIPPO_WEBHOOK_TOKEN;
  const given = new URL(req.url).searchParams.get("token") ?? "";
  if (!expected || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { event?: string; data?: { tracking_number?: string } } | null;
  const number = body?.data?.tracking_number;
  if (body?.event === "track_updated" && number) {
    try {
      await onTrackingUpdate(number);
    } catch (e) {
      console.error("Shippo tracking update failed", e);
      return new Response("Retry later", { status: 500 });
    }
  }
  flushEmailsSoon();
  return Response.json({ received: true });
}
