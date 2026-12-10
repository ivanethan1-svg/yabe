import { eq, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { stripeEvent } from "@/db/schema";
import { flushEmailsSoon } from "@/lib/email";
import { onAccountUpdated, onChargebackClosed, onChargebackOpened, onCheckoutCompleted, onCheckoutExpired } from "@/lib/payments";
import { getStripe } from "@/lib/stripe";

/**
 * Stripe calls this when something happens on its side. In the Stripe dashboard,
 * add this URL as a webhook endpoint for: checkout.session.completed,
 * checkout.session.expired, account.updated (from connected accounts too),
 * charge.dispute.created and charge.dispute.closed (card chargebacks).
 *
 * Only messages signed with STRIPE_WEBHOOK_SECRET are accepted. Each event is
 * logged once; one already handled is skipped, and one that failed is answered
 * with an error so Stripe sends it again. Anything missed here is still caught
 * by the daily check of the books against Stripe.
 */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Webhook secret not configured", { status: 500 });
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(await req.text(), req.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }

  const [row] = await db
    .insert(stripeEvent)
    .values({ id: event.id, type: event.type, attempts: 1 })
    .onConflictDoUpdate({ target: stripeEvent.id, set: { attempts: sql`${stripeEvent.attempts} + 1` } })
    .returning();
  if (row.processedAt) return Response.json({ received: true, duplicate: true });

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await onCheckoutCompleted(event.data.object.id);
        break;
      case "checkout.session.expired":
        await onCheckoutExpired(event.data.object.id);
        break;
      case "account.updated":
        await onAccountUpdated(event.data.object.id);
        break;
      case "charge.dispute.created":
        await onChargebackOpened(event.data.object);
        break;
      case "charge.dispute.closed":
        await onChargebackClosed(event.data.object);
        break;
    }
  } catch (e) {
    console.error(`Stripe event ${event.id} (${event.type}) failed`, e);
    await db
      .update(stripeEvent)
      .set({ lastError: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500) })
      .where(eq(stripeEvent.id, event.id));
    return new Response("Failed, retry later", { status: 500 });
  }
  await db.update(stripeEvent).set({ processedAt: new Date(), lastError: null }).where(eq(stripeEvent.id, event.id));
  flushEmailsSoon();
  return Response.json({ received: true });
}
