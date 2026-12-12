import { isHighValue, SHIPPING_CUSHION_RATE, SIGNATURE_FEE_CENTS, type Category } from "./rules";
import type { Parcel } from "./label-rules";

// Yabe's shipping quote, charged to the buyer at checkout. Yabe then buys the
// real label. Normally the quote is the carrier's live rate plus a 5% cushion
// (see shipping-live.ts). The table below is the fallback when the carrier
// can't be reached, and gives each category its parcel size and weight.
// If the label costs less, Yabe keeps the difference; if more, Yabe absorbs it
// (unless the seller misdeclared the item).

/** Package size and a base price per category, for a same-region shipment. */
export const PARCELS: Record<Exclude<Category, "Furniture">, { baseCents: number; lb: number; inches: [number, number, number] }> = {
  "Trading cards": { baseCents: 5_00, lb: 0.5, inches: [9, 6, 2] },
  Accessories: { baseCents: 6_00, lb: 1, inches: [10, 8, 4] },
  Watches: { baseCents: 7_00, lb: 1, inches: [8, 6, 4] },
  Clothing: { baseCents: 9_00, lb: 2, inches: [14, 10, 4] },
  Bags: { baseCents: 11_00, lb: 3, inches: [18, 14, 8] },
  Sneakers: { baseCents: 12_00, lb: 4, inches: [14, 10, 6] },
  Memorabilia: { baseCents: 12_00, lb: 3, inches: [16, 12, 6] },
  Electronics: { baseCents: 13_00, lb: 4, inches: [16, 12, 8] },
  "Sports gear": { baseCents: 16_00, lb: 8, inches: [24, 14, 10] },
  Art: { baseCents: 28_00, lb: 10, inches: [36, 30, 6] },
};

/** The box and weight Yabe guesses for a category, which the buyer's shipping quote was based on. */
export function defaultParcel(category: string): Parcel {
  const p = PARCELS[category as keyof typeof PARCELS] ?? PARCELS.Electronics;
  return { lb: p.lb, inches: [p.inches[0], p.inches[1], p.inches[2]] };
}

/**
 * Rough distance band from a ZIP code's first digit:
 * 0-2 east coast, 3-4 south/midwest east, 5-7 central, 8-9 west.
 */
export function zipRegion(zip: string): number {
  const d = Number(zip[0]);
  if (d <= 2) return 3;
  if (d <= 4) return 2;
  if (d <= 7) return 1;
  return 0;
}

/**
 * Each region crossed adds 25% to the base price. Over $500, the signature
 * confirmation fee is added on top.
 */
export function shippingQuoteCents(category: string, fromZip: string, toZip: string, priceCents: number): number {
  if (category === "Furniture") return 0; // local pickup
  const parcel = PARCELS[category as keyof typeof PARCELS] ?? PARCELS.Electronics;
  const regions = Math.abs(zipRegion(fromZip) - zipRegion(toZip));
  const postage = Math.round((parcel.baseCents * (1 + 0.25 * regions)) / 25) * 25; // to the nearest quarter
  return postage + signatureFeeCents(priceCents);
}

/** A live carrier rate plus Yabe's cushion, rounded up to the next quarter. */
export function cushionedCents(rateCents: number) {
  return Math.ceil((rateCents * (1 + SHIPPING_CUSHION_RATE)) / 25) * 25;
}

export function signatureFeeCents(priceCents: number) {
  return isHighValue(priceCents) ? SIGNATURE_FEE_CENTS : 0;
}

/**
 * The quote after the price changes (an accepted counter-offer): adds or removes
 * the signature fee if the new price crosses $500. Pickup deals stay at $0.
 */
export function requoteForPrice(shippingCents: number, oldPriceCents: number, newPriceCents: number) {
  if (shippingCents === 0) return 0;
  return shippingCents - signatureFeeCents(oldPriceCents) + signatureFeeCents(newPriceCents);
}

/** Pickup is "local" when both ZIPs share their first three digits (the same postal area). */
export function isLocal(zipA: string, zipB: string) {
  return zipA.slice(0, 3) === zipB.slice(0, 3);
}
