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

/**
 * Seller fee, taken from the payout: 8%, and never less than $2 a sale (Ethan, Dec 10:
 * "standard fees so we don't lose money"). Every sale costs Yabe a fixed 30c card fee,
 * a 25c payout fee and Stripe's $2 a month per seller who gets paid, so a percentage
 * alone loses money on small sales. eBay ($0.30-0.40 an order) and Grailed ($1.99
 * minimum) do the same.
 */
export const SELLER_FEE_RATE = 0.08;
export const SELLER_FEE_MIN_CENTS = 2_00;
/**
 * Buyer protection fee, added at checkout: 3% of the item price plus 50c (Vinted
 * charges 5% + $0.70, Mercari 3.6%). The 50c covers Stripe's fixed 30c per card payment.
 */
export const BUYER_PROTECTION_RATE = 0.03;
export const BUYER_PROTECTION_FIXED_CENTS = 50;
/**
 * What Stripe charges per US card payment (2.9% + 30c). Stripe keeps it even when
 * Yabe refunds, so it's one of the costs a seller pays back when a refund is their fault.
 * Used only when Stripe's actual fee for the payment wasn't recorded.
 */
export const CARD_FEE_RATE = 0.029;
export const CARD_FEE_FIXED_CENTS = 30;
/** Over this price (in cents) the seller must send a photo and delivery needs a signature. */
export const HIGH_VALUE_CENTS = 500_00;

/**
 * Added to the buyer's shipping quote when a signature is required (over $500),
 * since the carrier charges for it (Ethan approved, Dec 2026). About what USPS
 * charges for signature confirmation through Shippo.
 */
export const SIGNATURE_FEE_CENTS = 4_00;
/**
 * Yabe's shipping quote is the carrier's live rate plus this cushion, so small
 * differences when the real label is bought (address details, fuel surcharges)
 * don't come out of Yabe's pocket (Ethan, Dec 10).
 */
export const SHIPPING_CUSHION_RATE = 0.05;

/** Yabe ships within the United States only (Ethan, Dec 10). */
export const SHIPS_TO_COUNTRIES = ["US"] as const;

/** Days the buyer has to report a problem after delivery, and before the automatic payout. */
export const DISPUTE_WINDOW_DAYS = 3;

/** DEFAULT: business days the seller has to ship (or hand over) after the buyer pays. */
export const SHIP_WITHIN_BUSINESS_DAYS = 3;

/** Hours the buyer has to pay once both sides confirm. After that the deal is cancelled (Ethan, Dec 10). */
export const PAY_WITHIN_HOURS = 48;

/**
 * Business days after payment when Yabe refunds the buyer automatically if the
 * seller still hasn't shipped or handed it over and nobody acted (Ethan, Dec 10).
 */
export const AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS = 5;

/** Days after the seller marks a local pickup handed over before it counts as picked up (Ethan, Dec 10). */
export const PICKUP_AUTO_CONFIRM_DAYS = 3;

/** Days in transit with no delivery before staff are asked to look into it (Ethan, Dec 10). */
export const LOST_PACKAGE_DAYS = 14;

/** Deals a seller can have going at once, before shipping (Ethan, Dec 10). */
export const MAX_OPEN_DEALS_PER_SELLER = 10;

/** Failed payout attempts before staff are emailed. */
export const PAYOUT_FAILURES_BEFORE_ALERT = 2;

/**
 * Listing prices and counter-offers are whole dollars between $5 and $10,000 (Ethan, Dec 2026).
 * The floor was $1; it went up to $5 with the $2 minimum seller fee, so a seller always keeps most of the price.
 */
export const MIN_PRICE_CENTS = 5_00;
export const MAX_PRICE_CENTS = 10_000_00;

export function isPickupOnly(category: string) {
  return (PICKUP_ONLY_CATEGORIES as readonly string[]).includes(category);
}

export function isHighValue(priceCents: number) {
  return priceCents > HIGH_VALUE_CENTS;
}
