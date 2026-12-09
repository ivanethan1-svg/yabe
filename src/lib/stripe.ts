import "server-only";
import Stripe from "stripe";

let client: Stripe | null = null;

/** The Stripe client. Yabe only runs against test-mode keys until launch. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set. Add your Stripe test key to .env.");
  if (key.startsWith("sk_live_") && process.env.YABE_ALLOW_LIVE_PAYMENTS !== "true") {
    throw new Error("Refusing to use a live Stripe key. Yabe is in test mode.");
  }
  client ??= new Stripe(key);
  return client;
}

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}
