// Yabe's marketplace rules in one place. Ethan decided these on 2026-12-09.
// Anything marked DEFAULT is a placeholder Claude picked and Ethan can change.

export const CATEGORIES = [
  "Sneakers",
  "Clothing",
  "Accessories",
  "Bags",
  "Watches",
  "Trading cards",
  "Memorabilia",
  "Sports gear",
  "Electronics",
  "Art",
  "Furniture",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CONDITIONS = [
  "New",
  "New or like new",
  "Used, excellent",
  "Used, good",
  "Any",
] as const;
export type Condition = (typeof CONDITIONS)[number];

/** Furniture is local pickup only at launch. */
export const PICKUP_ONLY_CATEGORIES: readonly Category[] = ["Furniture"];

/** DEFAULT: items that can't be listed. */
export const BANNED_ITEMS = [
  "weapons",
  "alcohol and tobacco",
  "medicine",
  "live animals",
  "tickets",
  "gift cards",
  "counterfeits",
] as const;

/** Seller fee, taken from the payout: 8%. */
export const SELLER_FEE_RATE = 0.08;
/** Buyer protection fee, added at checkout: 3%. */
export const BUYER_PROTECTION_RATE = 0.03;
/** Over this price (in cents) the seller must send a photo and delivery needs a signature. */
export const HIGH_VALUE_CENTS = 500_00;

/**
 * Added to the buyer's shipping quote when a signature is required (over $500),
 * since the carrier charges for it (Ethan approved, Dec 2026). About what USPS
 * charges for signature confirmation through Shippo.
 */
export const SIGNATURE_FEE_CENTS = 4_00;
/** Days the buyer has to report a problem after delivery, and before the automatic payout. */
export const DISPUTE_WINDOW_DAYS = 3;

/** DEFAULT: business days the seller has to ship (or hand over) after the buyer pays. */
export const SHIP_WITHIN_BUSINESS_DAYS = 3;

/** Listing prices and counter-offers are whole dollars between $1 and $10,000 (Ethan, Dec 2026). */
export const MIN_PRICE_CENTS = 1_00;
export const MAX_PRICE_CENTS = 10_000_00;

export function isPickupOnly(category: string) {
  return (PICKUP_ONLY_CATEGORIES as readonly string[]).includes(category);
}

export function isHighValue(priceCents: number) {
  return priceCents > HIGH_VALUE_CENTS;
}
