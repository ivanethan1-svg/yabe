/**
 * The "Test mode" shortcut buttons (pretend delivery, skip the 3-day window).
 * They need YABE_TEST_TOOLS=true, and they never work with a live Stripe key,
 * so forgetting to switch them off at launch can't let anyone fake a delivery.
 */
export function testToolsOn() {
  return (
    process.env.YABE_TEST_TOOLS === "true" &&
    !(process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_live_") &&
    !(process.env.STRIPE_SECRET_KEY ?? "").startsWith("rk_live_")
  );
}
