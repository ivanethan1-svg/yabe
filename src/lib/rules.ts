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

/**
 * What can't be bought or sold on Yabe. Shown on the Post page and in the terms,
 * and it's the rulebook the AI checker reads (src/lib/moderation-ai.ts).
 */
export const BANNED_ITEMS = [
  "weapons, ammo and gun parts",
  "drugs, vapes and drug gear",
  "alcohol and tobacco",
  "medicine and supplements",
  "live animals and protected wildlife",
  "tickets, gift cards, cash and accounts",
  "counterfeits and stolen goods",
  "recalled or hazardous items",
  "adult content",
  "IDs, documents and personal data",
] as const;

/** Why a member reports something. */
export const REPORT_REASONS = {
  banned_item: "Banned item",
  scam: "Scam or fraud",
  counterfeit: "Fake or counterfeit",
  harassment: "Harassment or abuse",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

/** Reports one member can file a day. */
export const REPORTS_PER_DAY = 10;
/** A brand-new account's reports count for less with the AI. */
export const NEW_ACCOUNT_DAYS = 3;
/** This many different people reporting the same thing always reaches staff, whatever the AI thinks. */
export const ALWAYS_ESCALATE_REPORTERS = 3;
/** A new post the AI hasn't finished checking shows on the board anyway after this long. */
export const SCREENING_GRACE_MS = 2 * 60 * 1000;

/** Seller fee, taken from the payout: 8%, at least $3 (Ethan, Dec 10). */
export const SELLER_FEE_RATE = 0.08;
export const SELLER_FEE_MIN_CENTS = 3_00;
/**
 * Buyer protection fee, added at checkout: 3% of the item price + 50c (Ethan, Dec 10).
 * The 50c covers Stripe's fixed 30c per card payment, which a percentage alone doesn't
 * on small deals (Vinted charges 5% + $0.70, eBay adds $0.30-0.40 per order).
 */
export const BUYER_PROTECTION_RATE = 0.03;
export const BUYER_PROTECTION_FIXED_CENTS = 50;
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

/**
 * A seller's first few paid sales wait longer before the payout goes out (Ethan, Dec 11).
 * Stolen cards are usually reported by their owner within a week or two, and the
 * classic trick is one person buying from themselves with a stolen card to cash it
 * out as a payout. The buyer's 3-day problem window doesn't change.
 */
export const NEW_SELLER_SALES = 3;
export const NEW_SELLER_PAYOUT_DAYS = 7;
/**
 * A return delivered back to the seller: they have this many days to check it's what they
 * sent before the buyer is refunded (eBay gives sellers 2 business days). Ethan, Dec 12.
 */
export const RETURN_INSPECTION_DAYS = 2;
/**
 * A cancellation fee still not taken out of a new payout after this many days is taken back
 * from the seller's earlier payouts instead (a Stripe transfer reversal). If that fails, staff
 * are told once. Ethan approved collecting stale fees this way, Dec 12.
 */
export const STALE_SELLER_CHARGE_DAYS = 14;
/** The reason on a seller charge for a payout Stripe couldn't take back after a lost chargeback. */
export const CLAWBACK_REASON = "Payout taken back after a lost card chargeback";

/** DEFAULT: business days the seller has to ship (or hand over) after the buyer pays. */
export const SHIP_WITHIN_BUSINESS_DAYS = 3;

/** Hours the buyer has to pay once both sides confirm. After that the deal is cancelled (Ethan, Dec 10). */
export const PAY_WITHIN_HOURS = 48;

/**
 * Business days after payment when Yabe refunds the buyer automatically if the
 * seller still hasn't shipped or handed it over and nobody acted (Ethan, Dec 10).
 */
export const AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS = 5;

/**
 * Days the buyer has to confirm a local pickup the seller marked handed over WITHOUT the
 * buyer's pickup code. After that Yabe staff decide: it no longer counts as picked up by
 * itself (Ethan, Dec 12: a seller's word alone must not start the payout clock).
 */
export const PICKUP_AUTO_CONFIRM_DAYS = 3;

/** Days in transit with no delivery before staff are asked to look into it (Ethan, Dec 10). */
export const LOST_PACKAGE_DAYS = 14;

/** Deals a seller can have going at once, before shipping (Ethan, Dec 10). */
export const MAX_OPEN_DEALS_PER_SELLER = 10;

/** Failed payout attempts before staff are emailed. */
export const PAYOUT_FAILURES_BEFORE_ALERT = 2;

/**
 * When the seller is at fault (didn't ship, item not as described), they pay this
 * share of the price, capped, out of their next payout (Ethan, Dec 10).
 */
export const SELLER_FAULT_FEE_RATE = 0.05;
export const SELLER_FAULT_FEE_MAX_CENTS = 25_00;
/**
 * The seller-fault fee is never less than what the deal actually cost Yabe: the
 * shipping labels it bought plus the card fee Stripe keeps on a refund (Ethan, Dec 10).
 * Stripe's US card fee, used when its actual fee for the payment isn't known yet:
 */
export const CARD_FEE_RATE = 0.029;
export const CARD_FEE_FIXED_CENTS = 30;

/**
 * Sales tax (Ethan, Dec 10: Stripe Tax). Yabe is the marketplace facilitator, so it
 * collects tax for the states it's registered in (Texas first); Stripe charges no tax
 * elsewhere until Yabe registers there. Prices are before tax; tax is added on top.
 * Stripe product tax codes, one per line on the Checkout page:
 * - the item: general tangible goods
 * - shipping: Stripe's "shipping" code (Texas taxes delivery of taxable goods)
 * - buyer protection: treated as part of the item's sale price, so taxed like the
 *   item. The cautious choice; an accountant should confirm it.
 */
export const TAX_CODE_ITEM = "txcd_99999999";
export const TAX_CODE_SHIPPING = "txcd_92010001";
export const TAX_CODE_BUYER_PROTECTION = "txcd_99999999";

/** Listing prices and counter-offers are whole dollars between $5 and $10,000 (Ethan, Dec 2026; $5 floor Dec 10). */
export const MIN_PRICE_CENTS = 5_00;
export const MAX_PRICE_CENTS = 10_000_00;

export function isPickupOnly(category: string) {
  return (PICKUP_ONLY_CATEGORIES as readonly string[]).includes(category);
}

export function isHighValue(priceCents: number) {
  return priceCents > HIGH_VALUE_CENTS;
}

/**
 * Yabe keeps this much of its own money in Stripe on top of what open deals hold,
 * as a cushion for chargebacks and Stripe's monthly fees. Everything above it is
 * Yabe's to send to the business bank account.
 */
export const STRIPE_CUSHION_CENTS = 100_00;

/** Smallest payout to Yabe's bank worth making. */
export const MIN_BANK_PAYOUT_CENTS = 10_00;

/** Stripe activity this recent isn't checked yet: Yabe's own record of it may still be on its way. */
export const SYNC_SETTLE_MINUTES = 15;

/** Stripe Connect's charge when a seller's money goes on to their bank: 0.25% + 25¢ per payout. */
export const SELLER_PAYOUT_FEE_RATE = 0.0025;
export const SELLER_PAYOUT_FEE_FIXED_CENTS = 25;
/** Stripe Connect's monthly charge per seller who was paid that month. */
export const ACTIVE_SELLER_MONTHLY_CENTS = 2_00;

// ---------------------------------------------------------------------------
// Bidding (Ethan, Dec 12): a buyer can post a flat price, or a starting price that
// sellers bid down from. The buyer picks the winning bid (Ethan chose this, since each
// seller's shipping differs, so the lowest price isn't always the lowest total).
// The numbers below are DEFAULTS Claude picked and Ethan can change.
// ---------------------------------------------------------------------------

/** How long bidding can run, in days. The first is the default on the Post form. */
export const BIDDING_DAYS = [3, 1, 7] as const;
/** A new bid must be at least this much under the lowest bid so far. */
export const MIN_BID_STEP_CENTS = 1_00;
/** A bid this close to the end pushes the end back to this long from now, so nobody can snipe at the last second. */
export const ANTI_SNIPE_MINUTES = 10;
/**
 * Hours the buyer has to pick a bid once bidding ends (or once a picked seller's deal
 * falls through). 48, not 24, because the reminder email goes out with the once-a-day
 * job, so a buyer always gets at least a day after the email.
 */
export const PICK_WITHIN_HOURS = 48;
/** Live bids (on posts still taking bids) a seller can have at once. */
export const MAX_LIVE_BIDS_PER_SELLER = 10;

/** Wrong pickup codes a seller may type on one deal per hour. */
export const PICKUP_CODE_TRIES_PER_HOUR = 5;

/**
 * Whether a chat message looks like an attempt to pay or talk outside Yabe:
 * a payment app, a phone number or an email address. Used to show a warning,
 * never to block the message (people also swap sizes and model numbers).
 */
export function mentionsOffPlatform(text: string) {
  const t = text.toLowerCase();
  if (/\b(venmo|zelle|cash ?app|paypal|apple ?pay|google ?pay|western union|moneygram|wire transfer|gift ?cards?|crypto|bitcoin|whats ?app|telegram)\b/.test(t)) return true;
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/.test(t)) return true;
// A US phone number: 10 digits, with or without a leading 1 and the usual separators (a longer run, like tracking, isn't one).
  if (/(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/.test(t)) return true;
  return false;
}

export const OFF_PLATFORM_WARNING =
  "Reminder from Yabe: keep payment and contact here. A deal paid outside Yabe (Venmo, Zelle, Cash App and the like) " +
  "has no protection, and nobody at Yabe will ever ask you to pay that way. Asking for it can get an account closed.";

/** The two kinds of problem a buyer can report. "not_as_described" needs a photo in the chat first. */
export const PROBLEM_KINDS = ["not_received", "not_as_described"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];
export const isProblemKind = (v: string): v is ProblemKind => (PROBLEM_KINDS as readonly string[]).includes(v);

/** How a staff case starts when a pickup was never confirmed (see escalateUnconfirmedPickups). */
export const UNCONFIRMED_PICKUP_REASON = "Pickup not confirmed";

/** Returns or chargebacks in 90 days at which staff get an email about a member. */
export const REPEAT_TROUBLE_THRESHOLD = 2;
