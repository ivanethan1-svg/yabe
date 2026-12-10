import { BUYER_PROTECTION_RATE, SELLER_FEE_RATE } from "./rules";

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

export function sellerFee(priceCents: number) {
  return Math.round(priceCents * SELLER_FEE_RATE);
}

/** What the buyer pays: item price + shipping quote + 3% protection. */
export function buyerTotal(priceCents: number, shippingCents: number) {
  return priceCents + shippingCents + buyerProtectionFee(priceCents);
}

/** What the seller receives: item price minus the 8% Yabe fee. */
export function sellerPayout(priceCents: number) {
  return priceCents - sellerFee(priceCents);
}
