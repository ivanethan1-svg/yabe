import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The 4-digit code a buyer gives the seller when they pick an item up in person.
 * Worked out from the deal's id and the site's secret, so it never has to be
 * stored and can't be guessed from the id. The seller typing it in is the proof
 * of the hand-over; a seller's word alone never starts the payout clock.
 */
export function pickupCode(dealId: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set.");
  const n = createHmac("sha256", secret).update(`pickup-code:${dealId}`).digest().readUInt32BE(0) % 10_000;
  return String(n).padStart(4, "0");
}

export function pickupCodeMatches(dealId: string, typed: string) {
  const a = Buffer.from(pickupCode(dealId));
  const b = Buffer.from(typed.replace(/\D/g, "").padStart(4, "0").slice(0, 4));
  return typed.replace(/\D/g, "").length === 4 && timingSafeEqual(a, b);
}
