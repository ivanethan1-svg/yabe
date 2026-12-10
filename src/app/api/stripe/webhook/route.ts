import type Stripe from "stripe";
import { flushEmailsSoon } from "@/lib/email";
import { onAccountUpdated, onChargebackClosed, onChargebackOpened, onCheckoutCompleted, onCheckoutExpired } from "@/lib/payments";
import { getStripe } from "@/lib/stripe";

/**
 * Stripe calls this when something happens on its side. In the Stripe dashboard,
 * add this URL as a webhook endpoint for: checkout.session.completed,
 * checkout.session.expired, account.updated (from connected accounts too),
 * charge.dispute.created and charge.dispute.closed (card chargebacks).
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
  flushEmailsSoon();
  return Response.json({ received: true });
}
