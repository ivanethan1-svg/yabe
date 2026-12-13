import {
  BUYER_PROTECTION_FIXED_CENTS,
  BUYER_PROTECTION_RATE,
  CARD_FEE_FIXED_CENTS,
  CARD_FEE_RATE,
  SELLER_FAULT_FEE_MAX_CENTS,
  SELLER_FAULT_FEE_RATE,
  SELLER_FEE_MIN_CENTS,
  SELLER_FEE_RATE,
} from "./rules";

// All money is handled in whole cents so there are no rounding surprises.

export function formatMoney(cents: number) {
  const dollars = cents / 100 || 0; // no "-$0"
  return dollars.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** Always with cents ("$301.00"), for columns of figures where the decimal points must line up. */
export function formatMoneyExact(cents: number) {
  return (cents / 100 || 0).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Buyer protection: 3% of the item price + 50c. */
export function buyerProtectionFee(priceCents: number) {
  return Math.round(priceCents * BUYER_PROTECTION_RATE) + BUYER_PROTECTION_FIXED_CENTS;
}

/** How the buyer protection fee is described to people: "3% + 50¢". */
export const BUYER_PROTECTION_LABEL = `${Math.round(BUYER_PROTECTION_RATE * 100)}% + ${BUYER_PROTECTION_FIXED_CENTS}¢`;

/** 8% of the price, at least $3, and never more than the price itself. */
export function sellerFee(priceCents: number) {
  return Math.min(priceCents, Math.max(SELLER_FEE_MIN_CENTS, Math.round(priceCents * SELLER_FEE_RATE)));
}

/**
 * What a seller at fault pays: 5% of the price, at most $25, but never less than
 * `costsCents`, what the deal really cost Yabe (labels + the card fee Stripe keeps).
 */
export function sellerFaultFee(priceCents: number, costsCents = 0) {
  return Math.max(costsCents, Math.min(SELLER_FAULT_FEE_MAX_CENTS, Math.round(priceCents * SELLER_FAULT_FEE_RATE)));
}

/** Stripe's usual fee for a card payment of this size: 2.9% + 30c. */
export function cardFeeEstimate(chargedCents: number) {
  return Math.round(chargedCents * CARD_FEE_RATE) + CARD_FEE_FIXED_CENTS;
}

/** How the seller fee is described to people: "8%, $3 minimum". */
export const SELLER_FEE_LABEL = `${Math.round(SELLER_FEE_RATE * 100)}%, $${SELLER_FEE_MIN_CENTS / 100} minimum`;

/** What the buyer pays: item price + shipping quote + buyer protection. */
export function buyerTotal(priceCents: number, shippingCents: number) {
  return priceCents + shippingCents + buyerProtectionFee(priceCents);
}

/**
 * The sales tax that goes with `preTaxCents` of a payment: the same share of the
 * tax as of the pre-tax amount. Used when a refund (or a part Yabe keeps) covers
 * only some of what the buyer paid, so tax is given back in proportion.
 */
export function taxShare(p: { totalCents: number; taxCents: number }, preTaxCents: number) {
  const preTaxTotal = p.totalCents - p.taxCents;
  if (p.taxCents <= 0 || preTaxTotal <= 0) return 0;
  return Math.min(p.taxCents, Math.round((p.taxCents * preTaxCents) / preTaxTotal));
}

/** `preTaxCents` plus the sales tax that went with it. */
export function withTax(p: { totalCents: number; taxCents: number }, preTaxCents: number) {
  return preTaxCents + taxShare(p, preTaxCents);
}

/** What the seller receives: item price minus the Yabe fee. */
export function sellerPayout(priceCents: number) {
  return priceCents - sellerFee(priceCents);
}
