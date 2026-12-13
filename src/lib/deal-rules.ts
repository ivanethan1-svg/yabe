import { listingVisible } from "./moderation-rules";
import type { DealStage } from "@/db/schema";
import {
  AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS,
  DISPUTE_WINDOW_DAYS,
  isHighValue,
  isPickupOnly,
  LOST_PACKAGE_DAYS,
  NEW_SELLER_PAYOUT_DAYS,
  NEW_SELLER_SALES,
  MAX_OPEN_DEALS_PER_SELLER,
  MAX_PRICE_CENTS,
  MIN_PRICE_CENTS,
  PAY_WITHIN_HOURS,
  PICKUP_AUTO_CONFIRM_DAYS,
  RETURN_INSPECTION_DAYS,
  SHIP_WITHIN_BUSINESS_DAYS,
  STALE_SELLER_CHARGE_DAYS,
} from "./rules";
import { formatMoney } from "./money";

// Pure rules for what each side may do at each point in a deal.
// The database layer (deals.ts) calls these, then applies the change atomically.

export type Role = "buyer" | "seller";

export type DealFacts = {
  stage: DealStage;
  priceCents: number;
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  /** Whether the seller has sent at least one photo in the chat. */
  sellerSentPhoto: boolean;
  /** Whether the seller's Stripe account can receive payouts. */
  sellerPayoutsReady: boolean;
  category: string;
  paidAt: Date | null;
  deliveredAt: Date | null;
  /** A seller counter-offer waiting for the buyer, in cents. */
  counterCents: number | null;
  /** The buyer picked this seller's bid, so bidding set the price. */
  fromBid?: boolean;
  /** The buyer already said it's as described (a new seller's payout is waiting). */
  receiptConfirmed?: boolean;
};

export type Verdict = { ok: true } | { ok: false; reason: string };
const ok: Verdict = { ok: true };
const no = (reason: string): Verdict => ({ ok: false, reason });

/** `openDeals`: how many deals this seller already has going that haven't shipped yet. */
export function canAccept(
  l: { status: string; buyerId: string; screening?: string; createdAt?: Date; mode?: string },
  sellerId: string,
  openDeals = 0,
): Verdict {
  if (l.buyerId === sellerId) return no("You can't accept your own listing.");
  if (l.mode === "bids") return no("This post takes bids. Place a bid instead.");
  if (l.screening && l.createdAt && !listingVisible({ screening: l.screening, createdAt: l.createdAt })) {
    return no("This listing is being reviewed by Yabe staff.");
  }
  if (l.status === "talking") return no("Another seller is already talking with this buyer.");
  if (l.status !== "open") return no("This listing is no longer available.");
  if (openDeals >= MAX_OPEN_DEALS_PER_SELLER) {
    return no(`You have ${MAX_OPEN_DEALS_PER_SELLER} deals going already. Finish or back out of one before accepting another.`);
  }
  return ok;
}

export function canConfirm(d: DealFacts, role: Role): Verdict {
  if (d.stage !== "talking") return no("This deal is past the confirm step.");
  if (d.counterCents !== null) return no("Answer the counter-offer first.");
  if (d.priceCents < MIN_PRICE_CENTS) {
    return no(`Prices start at ${formatMoney(MIN_PRICE_CENTS)} now. Agree on a new price with a counter-offer first.`);
  }
  if (role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed) return no("You already confirmed.");
  if (role === "seller" && isHighValue(d.priceCents) && !d.sellerSentPhoto) {
    return no("Over $500: send at least one photo of the item before you confirm.");
  }
  if (role === "seller" && !d.sellerPayoutsReady) {
    return no("Set up payouts first, so Yabe can pay you when the deal is done.");
  }
  return ok;
}

export function canPay(d: DealFacts, role: Role): Verdict {
  if (role !== "buyer") return no("Only the buyer pays.");
  if (d.stage === "talking") return no("Both sides need to confirm first.");
  if (d.stage !== "confirmed") return no("This deal is already paid.");
  return ok;
}

export function canMarkShipped(d: DealFacts, role: Role): Verdict {
  if (role !== "seller") return no("Only the seller ships.");
  if (d.stage !== "paid") return no("The buyer hasn't paid yet, or it already shipped.");
  if (isPickupOnly(d.category)) return no("This item is local pickup only.");
  return ok;
}

export function canHandOver(d: DealFacts, role: Role): Verdict {
  if (role !== "seller") return no("Only the seller marks the hand-over.");
  if (d.stage !== "paid") return no("The buyer hasn't paid yet, or it was already handed over.");
  if (!isPickupOnly(d.category)) return no("This item ships; use the shipping step.");
  return ok;
}

export function canMarkDelivered(d: DealFacts): Verdict {
  if (d.stage !== "shipped") return no("Only a shipped item can be delivered.");
  if (isPickupOnly(d.category)) return no("For a local pickup, the buyer confirms they picked it up.");
  return ok;
}

/**
 * Local pickup: after the seller marks it handed over, the buyer confirms they
 * have it. Only then does the 3-day problem window (and the payout clock) start,
 * so a seller can't start it alone.
 */
export function canConfirmPickup(d: DealFacts, role: Role): Verdict {
  if (role !== "buyer") return no("Only the buyer confirms the pickup.");
  if (!isPickupOnly(d.category)) return no("This item ships; delivery is tracked by the carrier.");
  if (d.stage !== "shipped") return no("The seller hasn't marked it handed over yet.");
  return ok;
}

/** The buyer says it's as described, which pays the seller now. */
export function canReleaseByBuyer(d: DealFacts, role: Role): Verdict {
  if (role !== "buyer") return no("Only the buyer can release the payment.");
  if (d.stage !== "shipped" && d.stage !== "delivered") return no("Nothing to release yet.");
  if (d.receiptConfirmed) return no("You already confirmed it's as described.");
  return ok;
}

export function disputeDeadline(deliveredAt: Date) {
  return new Date(deliveredAt.getTime() + DISPUTE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

export function canReportProblem(d: DealFacts, role: Role, now = new Date()): Verdict {
  if (role !== "buyer") return no("Only the buyer can report a problem.");
  if (d.stage !== "shipped" && d.stage !== "delivered") return no("You can report a problem once it ships.");
  if (d.receiptConfirmed) return no("You confirmed it's as described, so the deal is done.");
  if (d.stage === "delivered" && d.deliveredAt && now > disputeDeadline(d.deliveredAt)) {
    return no(`The ${DISPUTE_WINDOW_DAYS}-day window to report a problem has passed.`);
  }
  return ok;
}

/**
 * Yabe pays the seller automatically once the dispute window passes with no report
 * (and, for a new seller, once their longer payout wait is over).
 */
export function autoReleaseDue(d: Pick<DealFacts, "stage" | "deliveredAt">, paidSales: number, now = new Date()) {
  return d.stage === "delivered" && d.deliveredAt !== null && now > payoutDueAt(d.deliveredAt, paidSales);
}

/** Whether a seller with this many paid sales still has the longer new-seller payout wait. */
export function isNewSeller(paidSales: number) {
  return paidSales < NEW_SELLER_SALES;
}

/**
 * When the seller can be paid: after the buyer's problem window, or for a new
 * seller after NEW_SELLER_PAYOUT_DAYS, whichever is later.
 */
export function payoutDueAt(deliveredAt: Date, paidSales: number) {
  const window = disputeDeadline(deliveredAt);
  if (!isNewSeller(paidSales)) return window;
  const held = new Date(deliveredAt.getTime() + NEW_SELLER_PAYOUT_DAYS * 24 * 60 * 60 * 1000);
  return held > window ? held : window;
}

/** Adds business days (Monday to Friday), ignoring holidays. */
export function addBusinessDays(from: Date, days: number) {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

export function shipDeadline(paidAt: Date) {
  return addBusinessDays(paidAt, SHIP_WITHIN_BUSINESS_DAYS);
}

/** If the seller hasn't shipped or handed over in time, the buyer can cancel for a full refund. */
export function canCancelUnshipped(d: DealFacts, role: Role, now = new Date()): Verdict {
  if (role !== "buyer") return no("Only the buyer can cancel for a refund.");
  if (d.stage !== "paid" || !d.paidAt) return no("This deal can't be cancelled now.");
  if (now < shipDeadline(d.paidAt)) return no("The seller still has time to ship.");
  return ok;
}

export function canUndoConfirm(d: DealFacts, role: Role): Verdict {
  if (d.stage !== "talking") return no("Both sides already confirmed, so this can't be undone.");
  if (!(role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed)) return no("You haven't confirmed yet.");
  return ok;
}

/** The seller proposes a different price while chatting. A new counter replaces a pending one. */
export function canCounter(d: DealFacts, role: Role, cents: number): Verdict {
  if (role !== "seller") return no("Only the seller can make a counter-offer.");
  if (d.fromBid) return no("The price was set by bidding, so counter-offers are off on this deal.");
  if (d.stage !== "talking") return no("The price is locked once both sides confirm.");
  if (!Number.isInteger(cents) || cents % 100 !== 0) return no("Use a whole-dollar price.");
  if (cents < MIN_PRICE_CENTS || cents > MAX_PRICE_CENTS) return no(`Counter between ${formatMoney(MIN_PRICE_CENTS)} and ${formatMoney(MAX_PRICE_CENTS)}.`);
  if (cents === d.priceCents) return no("That's already the price.");
  return ok;
}

export function canAnswerCounter(d: DealFacts, role: Role): Verdict {
  if (role !== "buyer") return no("Only the buyer can answer a counter-offer.");
  if (d.stage !== "talking" || d.counterCents === null) return no("There's no counter-offer to answer.");
  return ok;
}

/** Either side can back out until the buyer has paid. */
export function canBackOut(d: DealFacts): Verdict {
  if (d.stage !== "talking" && d.stage !== "confirmed") return no("The buyer already paid, so backing out needs Yabe's help.");
  return ok;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When an unpaid confirmed deal is cancelled automatically. */
export function payDeadline(confirmedAt: Date) {
  return new Date(confirmedAt.getTime() + PAY_WITHIN_HOURS * 60 * 60 * 1000);
}

export function autoCancelUnpaidDue(d: { stage: DealStage; confirmedAt: Date | null }, now = new Date()) {
  return d.stage === "confirmed" && d.confirmedAt !== null && now > payDeadline(d.confirmedAt);
}

/** When Yabe refunds the buyer on its own if the seller never shipped. */
export function autoRefundDeadline(paidAt: Date) {
  return addBusinessDays(paidAt, AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS);
}

export function autoRefundUnshippedDue(d: { stage: DealStage; paidAt: Date | null }, now = new Date()) {
  return d.stage === "paid" && d.paidAt !== null && now > autoRefundDeadline(d.paidAt);
}

/** When a local pickup the seller marked handed over counts as picked up, if the buyer did nothing. */
export function pickupAutoConfirmAt(handedOverAt: Date) {
  return new Date(handedOverAt.getTime() + PICKUP_AUTO_CONFIRM_DAYS * DAY_MS);
}

export function pickupAutoConfirmDue(
  d: { stage: DealStage; category: string; shippedAt: Date | null },
  now = new Date(),
) {
  return d.stage === "shipped" && isPickupOnly(d.category) && d.shippedAt !== null && now > pickupAutoConfirmAt(d.shippedAt);
}

/** A shipped package that should have arrived by now: staff look into it. */
export function lostPackageDue(
  d: { stage: DealStage; category: string; shippedAt: Date | null; lostFlaggedAt: Date | null },
  now = new Date(),
) {
  return (
    d.stage === "shipped" &&
    !isPickupOnly(d.category) &&
    d.shippedAt !== null &&
    d.lostFlaggedAt === null &&
    now.getTime() > d.shippedAt.getTime() + LOST_PACKAGE_DAYS * DAY_MS
  );
}

/** When a return delivered back to the seller is refunded, if the seller does nothing. */
export function returnRefundDueAt(returnDeliveredAt: Date) {
  return new Date(returnDeliveredAt.getTime() + RETURN_INSPECTION_DAYS * DAY_MS);
}

export function returnRefundDue(d: { stage: DealStage; returnDeliveredAt: Date | null }, now = new Date()) {
  return d.stage === "returning" && d.returnDeliveredAt !== null && now > returnRefundDueAt(d.returnDeliveredAt);
}

/**
 * The seller checks a return that reached them: they say it came back fine (the buyer is
 * refunded now), or report that it isn't what they sent (the refund waits for staff).
 */
export function canInspectReturn(d: { stage: DealStage; returnDeliveredAt: Date | null }, role: Role): Verdict {
  if (role !== "seller") return no("Only the seller checks a return.");
  if (d.stage !== "returning") return no("This deal isn't being returned.");
  if (!d.returnDeliveredAt) return no("The return hasn't been delivered to you yet.");
  return ok;
}

/** A cancellation fee old enough to take back from the seller's earlier payouts. */
export function sellerChargeStale(c: { createdAt: Date; settledAt: Date | null; waivedAt: Date | null }, now = new Date()) {
  return !c.settledAt && !c.waivedAt && now.getTime() > c.createdAt.getTime() + STALE_SELLER_CHARGE_DAYS * DAY_MS;
}

/** Yabe staff settle a reported problem: pay the seller, or refund the buyer. */
export function canResolveDispute(d: Pick<DealFacts, "stage">): Verdict {
  if (d.stage !== "disputed") return no("This deal has no open problem to settle.");
  return ok;
}

export function canChat(stage: DealStage): Verdict {
  if (stage === "cancelled") return no("This deal was cancelled.");
  if (stage === "completed") return no("This deal is complete.");
  if (stage === "refunded") return no("This deal was refunded.");
  return ok;
}

/** True when this confirm is the second one, which moves the deal forward. */
export function completesConfirm(d: DealFacts, role: Role) {
  return role === "buyer" ? d.sellerConfirmed : d.buyerConfirmed;
}

export type Step = { title: string; detail: string };

/** The step tracker shown beside the chat, matching the prototype. */
export function stepsFor(priceCents: number, category: string, sellerPaidSales = NEW_SELLER_SALES): Step[] {
  const big = isHighValue(priceCents);
  const pickup = isPickupOnly(category);
  return [
    { title: "Chat and swap photos", detail: "Agree on condition and details" + (big ? ". Over $500 needs photo proof" : "") },
    { title: "Both confirm", detail: "Then the buyer pays and Yabe holds the money" },
    pickup
      ? { title: "Local pickup", detail: "Meet up; the buyer gives the seller their pickup code" }
      : { title: "Seller ships", detail: big ? "Prepaid label, signature on delivery" : "Prepaid label, tracking in chat" },
    { title: pickup ? "Picked up" : "Delivered", detail: "Buyer has 3 days to report a problem" },
    {
      title: "Seller paid",
      detail: isNewSeller(sellerPaidSales)
        ? `${NEW_SELLER_PAYOUT_DAYS} days after ${pickup ? "pickup" : "delivery"} (new seller), if no problem is reported`
        : "When the buyer OKs it, or 3 days after delivery",
    },
  ];
}

/** Index of the current step in stepsFor(), or -1 for a cancelled or refunded deal. */
export function currentStep(d: Pick<DealFacts, "stage" | "buyerConfirmed" | "sellerConfirmed">) {
  switch (d.stage) {
    case "talking":
      return d.buyerConfirmed || d.sellerConfirmed ? 1 : 0;
    case "confirmed":
    case "paid":
      return 2;
    case "shipped":
      return 3;
    case "delivered":
    case "disputed":
      return 4;
    case "completed":
      return 5;
    case "cancelled":
    case "refunded":
    case "returning":
      return -1;
  }
}

/**
 * How many steps a deal finished before it ended early (cancelled, being returned or
 * refunded), so the tracker still shows how far it got.
 */
export function stepsReached(d: {
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  paidAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
}) {
  if (d.deliveredAt) return 4;
  if (d.shippedAt) return 3;
  if (d.paidAt) return 2;
  return d.buyerConfirmed && d.sellerConfirmed ? 2 : 1;
}

export const STAGE_LABEL: Record<DealStage, string> = {
  talking: "Chatting",
  confirmed: "Waiting for payment",
  paid: "Waiting to ship",
  shipped: "In transit",
  delivered: "Delivered",
  disputed: "Problem reported",
  returning: "Being returned",
  completed: "Complete",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

/** The stage label, worded for local pickups where they differ. */
export function stageLabel(stage: DealStage, category: string) {
  if (isPickupOnly(category)) {
    if (stage === "paid") return "Waiting for pickup";
    if (stage === "shipped") return "Handed over, buyer to confirm";
    if (stage === "delivered") return "Picked up";
  }
  return STAGE_LABEL[stage];
}
