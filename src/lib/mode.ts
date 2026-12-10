/**
 * Whether Yabe is handling real money: true when the Stripe key is a live one
 * (secret "sk_live_" or restricted "rk_live_"). Other services must match it: a live
 * Stripe key with a test Shippo key would let made-up test tracking release real payouts.
 */
export function stripeIsLive() {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  return key.startsWith("sk_live_") || key.startsWith("rk_live_");
}
