import type { DealStage } from "@/db/schema";
import { isHighValue, isPickupOnly } from "./rules";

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
};

export type Verdict = { ok: true } | { ok: false; reason: string };
const ok: Verdict = { ok: true };
const no = (reason: string): Verdict => ({ ok: false, reason });

export function canAccept(l: { status: string; buyerId: string }, sellerId: string): Verdict {
  if (l.buyerId === sellerId) return no("You can't accept your own listing.");
  if (l.status === "talking") return no("Another seller is already talking with this buyer.");
  if (l.status !== "open") return no("This listing is no longer available.");
  return ok;
}

export function canConfirm(d: DealFacts, role: Role): Verdict {
  if (d.stage !== "talking") return no("This deal is past the confirm step.");
  if (role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed) return no("You already confirmed.");
  if (role === "seller" && isHighValue(d.priceCents) && !d.sellerSentPhoto) {
    return no("Over $500: send at least one photo of the item before you confirm.");
  }
  return ok;
}

export function canUndoConfirm(d: DealFacts, role: Role): Verdict {
  if (d.stage !== "talking") return no("Both sides already confirmed, so this can't be undone.");
  if (!(role === "buyer" ? d.buyerConfirmed : d.sellerConfirmed)) return no("You haven't confirmed yet.");
  return ok;
}

/** Either side can back out until both have confirmed. */
export function canBackOut(d: DealFacts): Verdict {
  if (d.stage !== "talking") return no("Both sides confirmed, so backing out needs Yabe's help.");
  return ok;
}

export function canChat(stage: DealStage): Verdict {
  if (stage === "cancelled") return no("This deal was cancelled.");
  if (stage === "completed") return no("This deal is complete.");
  return ok;
}

/** True when this confirm is the second one, which moves the deal forward. */
export function completesConfirm(d: DealFacts, role: Role) {
  return role === "buyer" ? d.sellerConfirmed : d.buyerConfirmed;
}

export type Step = { title: string; detail: string };

/** The step tracker shown beside the chat, matching the prototype. */
export function stepsFor(priceCents: number, category: string): Step[] {
  const big = isHighValue(priceCents);
  const pickup = isPickupOnly(category);
  return [
    { title: "Chat and swap photos", detail: "Agree on condition and details" + (big ? ". Over $500 needs photo proof" : "") },
    { title: "Both confirm", detail: "Buyer is charged, Yabe holds the money" },
    pickup
      ? { title: "Local pickup", detail: "Meet up and hand it over" }
      : { title: "Seller ships", detail: big ? "Prepaid label, signature on delivery" : "Prepaid label, tracking in chat" },
    { title: "Delivered", detail: "Buyer has 3 days to report a problem" },
    { title: "Seller paid", detail: "When the buyer OKs it, or 3 days after delivery" },
  ];
}

/** Index of the current step in stepsFor(), or -1 for a cancelled deal. */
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
      return -1;
  }
}

export const STAGE_LABEL: Record<DealStage, string> = {
  talking: "Chatting",
  confirmed: "Waiting for payment",
  paid: "Waiting to ship",
  shipped: "In transit",
  delivered: "Delivered",
  disputed: "Problem reported",
  completed: "Complete",
  cancelled: "Cancelled",
};
