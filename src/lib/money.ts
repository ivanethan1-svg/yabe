import {
  BUYER_PROTECTION_FIXED_CENTS,
  BUYER_PROTECTION_RATE,
  CARD_FEE_FIXED_CENTS,
  CARD_FEE_RATE,
  SELLER_FEE_MIN_CENTS,
  SELLER_FEE_RATE,
} from "./rules";

// All money is handled in whole cents so there are no rounding surprises.

export function formatMoney(cents: number) {
  const dollars = cents / 100;
  return dollars.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** Buyer protection: 3% of the item price + 50c. */
export function buyerProtectionFee(priceCents: number) {
  return Math.round(priceCents * BUYER_PROTECTION_RATE) + BUYER_PROTECTION_FIXED_CENTS;
}

/** Seller fee: 8% of the price, at least $2, and never more than the price itself. */
export function sellerFee(priceCents: number) {
  return Math.min(Math.max(0, priceCents), Math.max(Math.round(priceCents * SELLER_FEE_RATE), SELLER_FEE_MIN_CENTS));
}

/** Stripe's usual fee for a card payment of this size: 2.9% + 30c. */
export function cardFeeEstimate(chargedCents: number) {
  return Math.round(chargedCents * CARD_FEE_RATE) + CARD_FEE_FIXED_CENTS;
}

/** How the fees read to people, e.g. "8% (at least $2)" and "3% + 50¢". */
export const SELLER_FEE_LABEL = `${Math.round(SELLER_FEE_RATE * 100)}% (at least ${formatMoney(SELLER_FEE_MIN_CENTS)})`;
export const BUYER_PROTECTION_LABEL = `${Math.round(BUYER_PROTECTION_RATE * 100)}% + ${BUYER_PROTECTION_FIXED_CENTS}¢`;

/** What the buyer pays: item price + shipping quote + protection. */
export function buyerTotal(priceCents: number, shippingCents: number) {
  return priceCents + shippingCents + buyerProtectionFee(priceCents);
}

/** What the seller receives: item price minus the Yabe fee. */
export function sellerPayout(priceCents: number) {
  return priceCents - sellerFee(priceCents);
}
