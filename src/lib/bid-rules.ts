// Pure rules for posts that take bids (no database). See src/lib/bids.ts for the changes.
//
// How bidding works (Ethan, Dec 12):
// - The buyer posts a starting price, the most they'll pay, and bidding runs 1, 3 or 7 days.
// - Sellers bid lower. Each bid is at least $1 under the lowest so far. One bid per seller,
//   only ever lowered, never taken back. A bid in the last 10 minutes adds time.
// - The buyer can pick any bid at any time, or within PICK_WITHIN_HOURS after bidding ends.
//   Picking opens the normal deal chat at the bid's price and shipping.
// - If that deal falls through before payment, the buyer gets another PICK_WITHIN_HOURS
//   to pick one of the other bids. If nobody is picked in time, the post closes.

import { formatMoney } from "./money";
import { listingVisible } from "./moderation-rules";
import {
  ANTI_SNIPE_MINUTES,
  BIDDING_DAYS,
  MAX_LIVE_BIDS_PER_SELLER,
  MAX_PRICE_CENTS,
  MIN_BID_STEP_CENTS,
  MIN_PRICE_CENTS,
  PICK_WITHIN_HOURS,
} from "./rules";

export type ListingMode = "flat" | "bids";

export type Verdict = { ok: true } | { ok: false; reason: string };
const ok: Verdict = { ok: true };
const no = (reason: string): Verdict => ({ ok: false, reason });

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

export function isBiddingDays(days: number): days is (typeof BIDDING_DAYS)[number] {
  return (BIDDING_DAYS as readonly number[]).includes(days);
}

export function biddingEndsAt(postedAt: Date, days: number) {
  return new Date(postedAt.getTime() + days * 24 * HOUR);
}

/**
 * Where a post that takes bids stands.
 * - bidding: sellers can bid; the buyer can already pick one
 * - picking: bidding ended; the buyer can still pick until `pickBy`
 * - expired: nobody was picked in time (the daily job closes the post)
 * - done:    a picked deal is going, or the post is sold or taken down
 * `lastDealEndedAt`: when the latest picked deal on this post was cancelled, if one was.
 */
export type BidPhase = "bidding" | "picking" | "expired" | "done";

export function pickBy(endsAt: Date, lastDealEndedAt: Date | null) {
  const from = lastDealEndedAt && lastDealEndedAt > endsAt ? lastDealEndedAt : endsAt;
  return new Date(from.getTime() + PICK_WITHIN_HOURS * HOUR);
}

export function bidPhase(
  l: { status: string; biddingEndsAt: Date | null },
  lastDealEndedAt: Date | null,
  now = new Date(),
): BidPhase {
  if (l.status !== "open" || !l.biddingEndsAt) return "done";
  if (now < l.biddingEndsAt) return "bidding";
  if (now < pickBy(l.biddingEndsAt, lastDealEndedAt)) return "picking";
  return "expired";
}

/** The lowest a new bid can be, given the starting price and the lowest bid so far. */
export function maxNextBidCents(startCents: number, lowestCents: number | null) {
  return lowestCents === null ? startCents : lowestCents - MIN_BID_STEP_CENTS;
}

/**
 * Can `sellerId` bid `cents` on this post?
 * `myBidCents`: their own bid so far; `liveBids`: their bids on other posts still taking bids;
 * `openDeals`: their deals not shipped yet (the same cap as accepting a flat price).
 */
export function canBid(
  l: { buyerId: string; mode: string; status: string; priceCents: number; biddingEndsAt: Date | null; screening?: string; createdAt?: Date },
  sellerId: string,
  cents: number,
  facts: { lowestCents: number | null; myBidCents: number | null; liveBids: number; openDeals: number; maxOpenDeals: number; payoutsReady?: boolean },
  now = new Date(),
): Verdict {
  if (l.mode !== "bids") return no("This post has a set price. Accept it instead of bidding.");
  if (l.buyerId === sellerId) return no("You can't bid on your own post.");
  if (l.screening && l.createdAt && !listingVisible({ screening: l.screening, createdAt: l.createdAt })) {
    return no("This post is being reviewed by Yabe staff.");
  }
  if (bidPhase(l, null, now) !== "bidding") return no("Bidding on this post has ended.");
  // Stripe checks a seller's ID and bank when they set up payouts. Asking for that before a
  // bid keeps throwaway accounts from bidding $5 on posts they never mean to sell.
  if (facts.payoutsReady === false) return no("Set up payouts first (it takes a few minutes), then come back to bid.");
  if (!Number.isInteger(cents) || cents % 100 !== 0) return no("Bid a whole-dollar price.");
  if (cents < MIN_PRICE_CENTS) return no(`Bids start at ${formatMoney(MIN_PRICE_CENTS)}.`);
  if (cents > MAX_PRICE_CENTS) return no(`Bids can be at most ${formatMoney(MAX_PRICE_CENTS)}.`);
  if (facts.myBidCents !== null && facts.myBidCents === facts.lowestCents) {
    return no("You already have the lowest bid.");
  }
  const max = maxNextBidCents(l.priceCents, facts.lowestCents);
  if (max < MIN_PRICE_CENTS) return no(`The bidding has reached ${formatMoney(MIN_PRICE_CENTS)}, the lowest price allowed.`);
  if (cents > max) {
    return no(
      facts.lowestCents === null
        ? `Bid ${formatMoney(l.priceCents)} or less, the buyer's starting price.`
        : `Bid ${formatMoney(max)} or less, at least ${formatMoney(MIN_BID_STEP_CENTS)} under the lowest bid.`,
    );
  }
  if (facts.myBidCents === null && facts.liveBids >= MAX_LIVE_BIDS_PER_SELLER) {
    return no(`You have ${MAX_LIVE_BIDS_PER_SELLER} live bids already. Wait for one to end before bidding on another post.`);
  }
  if (facts.openDeals >= facts.maxOpenDeals) {
    return no(`You have ${facts.maxOpenDeals} deals going already. Finish or back out of one before bidding.`);
  }
  return ok;
}

/** A bid close to the end moves the end so everyone has ANTI_SNIPE_MINUTES to answer it. */
export function endAfterBid(endsAt: Date, now = new Date()) {
  const floor = new Date(now.getTime() + ANTI_SNIPE_MINUTES * MINUTE);
  return floor > endsAt ? floor : endsAt;
}

/** Can the buyer pick this bid? `alreadyPicked`: a deal was made from it before (and fell through). */
export function canPick(
  l: { buyerId: string; mode: string; status: string; biddingEndsAt: Date | null },
  buyerId: string,
  b: { listingId: string; alreadyPicked: boolean } | null,
  listingId: string,
  lastDealEndedAt: Date | null,
  now = new Date(),
): Verdict {
  if (l.buyerId !== buyerId) return no("Only the buyer can pick a bid.");
  if (l.mode !== "bids") return no("This post doesn't take bids.");
  if (l.status === "talking") return no("You're already talking with a seller about this post.");
  const phase = bidPhase(l, lastDealEndedAt, now);
  if (phase === "expired") return no("The time to pick a bid has passed.");
  if (phase === "done") return no("This post is no longer open.");
  if (!b || b.listingId !== listingId) return no("Bid not found.");
  if (b.alreadyPicked) return no("That seller's deal already fell through. Pick another bid.");
  return ok;
}

/** How long is left, in plain words: "2 days 3 hours", "45 minutes". */
export function timeLeft(until: Date, now = new Date()) {
  const ms = until.getTime() - now.getTime();
  if (ms <= 0) return "no time";
  const mins = Math.ceil(ms / MINUTE);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}${mins % 60 ? ` ${mins % 60} min` : ""}`;
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return `${days} day${days === 1 ? "" : "s"}${h ? ` ${h} hour${h === 1 ? "" : "s"}` : ""}`;
}
