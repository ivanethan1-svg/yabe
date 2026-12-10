import "server-only";
import Stripe from "stripe";
import { stripeIsLive } from "@/lib/mode";

let client: Stripe | null = null;

/** The Stripe client. Yabe only runs against test-mode keys until launch. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set. Add your Stripe test key to .env.");
  if (stripeIsLive() && process.env.YABE_ALLOW_LIVE_PAYMENTS !== "true") {
    throw new Error("Refusing to use a live Stripe key. Yabe is in test mode.");
  }
  // The fetch-based client works everywhere Next.js runs, and honours proxy settings in development.
  client ??= new Stripe(key, { httpClient: Stripe.createFetchHttpClient() });
  return client;
}

export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}
