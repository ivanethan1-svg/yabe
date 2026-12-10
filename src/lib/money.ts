import {
  BUYER_PROTECTION_RATE,
  SELLER_FAULT_FEE_MAX_CENTS,
  SELLER_FAULT_FEE_RATE,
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

export function buyerProtectionFee(priceCents: number) {
  return Math.round(priceCents * BUYER_PROTECTION_RATE);
}

/** 8% of the price, at least $3, and never more than the price itself. */
export function sellerFee(priceCents: number) {
  return Math.min(priceCents, Math.max(SELLER_FEE_MIN_CENTS, Math.round(priceCents * SELLER_FEE_RATE)));
}

/** What a seller at fault pays: 5% of the price, at most $25. */
export function sellerFaultFee(priceCents: number) {
  return Math.min(SELLER_FAULT_FEE_MAX_CENTS, Math.round(priceCents * SELLER_FAULT_FEE_RATE));
}

/** How the seller fee is described to people: "8%, $3 minimum". */
export const SELLER_FEE_LABEL = `${Math.round(SELLER_FEE_RATE * 100)}%, $${SELLER_FEE_MIN_CENTS / 100} minimum`;

/** What the buyer pays: item price + shipping quote + 3% protection. */
export function buyerTotal(priceCents: number, shippingCents: number) {
  return priceCents + shippingCents + buyerProtectionFee(priceCents);
}

/** What the seller receives: item price minus the Yabe fee. */
export function sellerPayout(priceCents: number) {
  return priceCents - sellerFee(priceCents);
}
