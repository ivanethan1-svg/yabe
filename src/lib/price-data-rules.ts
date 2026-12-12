/**
 * Price data rules with no database: event kinds, the reason lists members pick
 * from, and the math for the staff Price data page. See src/lib/price-data.ts.
 */

export const PRICE_EVENT_KINDS = [
  "posted", // buyer posted a wanted listing at a price
  "accepted", // a seller accepted it at that price
  "countered", // the seller proposed another price
  "counter_accepted",
  "counter_declined",
  "backed_out", // buyer or seller ended the deal before payment (reason picked)
  "unpaid_timeout", // the buyer didn't pay in time, so Yabe cancelled
  "listing_closed", // the buyer took their post down (reason picked)
  "listing_removed", // staff took the post down
  "bid", // a seller bid on a post that takes bids, or lowered their bid (cents: the bid)
  "bid_picked", // the buyer picked a bid, which opened a deal (cents: the bid)
  "pick_reminder", // bidding ended; Yabe emailed the buyer to pick a bid (cents: the lowest bid)
  "bidding_no_pick", // nobody was picked in time, so Yabe closed the post (cents: the lowest bid, if any)
] as const;
export type PriceEventKind = (typeof PRICE_EVENT_KINDS)[number];

type Reasons = Readonly<Record<string, string>>;

/** Why the buyer took their own post down. */
export const CLOSE_REASONS: Reasons = {
  got_elsewhere: "I got it somewhere else",
  no_sellers: "No sellers at my price",
  changed_mind: "I don't want it anymore",
  other: "Something else",
};

/** Why the buyer backed out of a deal before paying. */
export const BUYER_BACK_OUT_REASONS: Reasons = {
  price_too_high: "The price went too high",
  item_not_right: "The item wasn't what I wanted",
  got_elsewhere: "I got it somewhere else",
  no_reply: "The seller stopped replying",
  changed_mind: "I don't want it anymore",
  other: "Something else",
};

/** Why the seller backed out of a deal before the buyer paid. */
export const SELLER_BACK_OUT_REASONS: Reasons = {
  price_too_low: "The price is too low",
  sold_elsewhere: "I sold it or don't have it anymore",
  no_reply: "The buyer stopped replying",
  details: "We couldn't agree on the details",
  other: "Something else",
};

/** Every reason key, worded for staff (who sees both sides). */
export const REASON_LABELS: Reasons = {
  ...CLOSE_REASONS,
  ...BUYER_BACK_OUT_REASONS,
  ...SELLER_BACK_OUT_REASONS,
  no_reply: "The other side stopped replying",
  not_paid: "Buyer didn't pay in time",
  staff_removed: "Staff took it down",
  member_suspended: "Staff suspended the buyer",
  changed_mind: "Buyer didn't want it anymore",
  other: "Something else",
};

/** The picked reason if it's on the list, else null (an old form or a tampered one). */
export function cleanReason(list: Reasons, value: unknown): string | null {
  return typeof value === "string" && Object.hasOwn(list, value) ? value : null;
}

/** A post nobody has accepted for this long is the clearest sign its price is too low. */
export const UNTOUCHED_DAYS = 7;

/** One wanted post with what happened to it. Built by priceRows() in price-data.ts. */
export type PriceRow = {
  listingId: string;
  postedAt: Date;
  category: string;
  title: string;
  brand: string | null;
  condition: string;
  size: string | null;
  askedCents: number;
  status: string;
  /** Signed-in members other than the buyer who opened the post, and how many times in all. */
  viewers: number;
  views: number;
  deals: number;
  firstAcceptAt: Date | null;
  counters: number;
  /** The deal that was paid for, if any. */
  soldCents: number | null;
  shippingCents: number | null;
  paidAt: Date | null;
  /** completed, refunded, or the deal's stage while it's still going. */
  outcome: string | null;
  closeReason: string | null;
  lastBackOutReason: string | null;
  /** "flat" or "bids". For bids, askedCents is the starting price. */
  mode: string;
  /** Sellers who bid, and the lowest bid. Zero and null on flat-price posts. */
  bidders: number;
  lowestBidCents: number | null;
};

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

const HOUR = 60 * 60 * 1000;

export type CategorySummary = {
  category: string;
  posts: number;
  medianAskedCents: number | null;
  /** Share of posts that got at least one seller, 0 to 1. */
  acceptedShare: number | null;
  medianHoursToAccept: number | null;
  /** Open posts nobody has accepted for UNTOUCHED_DAYS or more. */
  untouched: number;
  avgViewers: number | null;
  sold: number;
  medianSoldCents: number | null;
  /** Median of sale price ÷ asked price for sold posts (1.1 = sold 10% above the ask). */
  medianSoldVsAsked: number | null;
  counters: number;
};

export function summarize(rows: PriceRow[], now = new Date()): CategorySummary[] {
  const byCat = new Map<string, PriceRow[]>();
  for (const r of rows) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r]);
  const out: CategorySummary[] = [];
  for (const [category, rs] of byCat) {
    const accepted = rs.filter((r) => r.firstAcceptAt);
    const sold = rs.filter((r) => r.soldCents != null);
    out.push({
      category,
      posts: rs.length,
      medianAskedCents: median(rs.map((r) => r.askedCents)),
      acceptedShare: rs.length ? accepted.length / rs.length : null,
      medianHoursToAccept: median(accepted.map((r) => Math.round((r.firstAcceptAt!.getTime() - r.postedAt.getTime()) / HOUR))),
      untouched: rs.filter((r) => isUntouched(r, now)).length,
      avgViewers: rs.length ? rs.reduce((n, r) => n + r.viewers, 0) / rs.length : null,
      sold: sold.length,
      medianSoldCents: median(sold.map((r) => r.soldCents!)),
      medianSoldVsAsked: sold.length
        ? median(sold.map((r) => Math.round((r.soldCents! / r.askedCents) * 100)))! / 100
        : null,
      counters: rs.reduce((n, r) => n + r.counters, 0),
    });
  }
  return out.sort((a, b) => b.posts - a.posts || a.category.localeCompare(b.category));
}

/** Still open, never accepted, and up for UNTOUCHED_DAYS or more. */
export function isUntouched(r: PriceRow, now = new Date()) {
  return r.status === "open" && r.deals === 0 && now.getTime() - r.postedAt.getTime() >= UNTOUCHED_DAYS * 24 * HOUR;
}

/** How often each reason was picked, most common first. */
export function reasonCounts(reasons: (string | null)[]) {
  const counts = new Map<string, number>();
  for (const r of reasons) if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts].map(([reason, count]) => ({ reason, label: REASON_LABELS[reason] ?? reason, count })).sort((a, b) => b.count - a.count);
}

const cell = (v: string | number | null) => {
  const s = v == null ? "" : String(v);
  // Quote everything a spreadsheet could misread, and stop formulas (=, +, -, @) from running.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const dollars = (c: number | null) => (c == null ? null : (c / 100).toFixed(2));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const PRICE_CSV_HEADER = [
  "listing_id",
  "posted_at_utc",
  "category",
  "title",
  "brand",
  "condition",
  "size",
  "asked",
  "status",
  "seller_viewers",
  "views",
  "deals",
  "first_accept_at_utc",
  "hours_to_first_accept",
  "counters",
  "sold_price",
  "shipping_charged",
  "paid_at_utc",
  "outcome",
  "close_reason",
  "last_back_out_reason",
  "mode",
  "bidders",
  "lowest_bid",
];

export function priceCsv(rows: PriceRow[]): string {
  const lines = rows.map((r) =>
    [
      r.listingId,
      iso(r.postedAt),
      r.category,
      r.title,
      r.brand,
      r.condition,
      r.size,
      dollars(r.askedCents),
      r.status,
      r.viewers,
      r.views,
      r.deals,
      iso(r.firstAcceptAt),
      r.firstAcceptAt ? Math.round((r.firstAcceptAt.getTime() - r.postedAt.getTime()) / HOUR) : null,
      r.counters,
      dollars(r.soldCents),
      dollars(r.shippingCents),
      iso(r.paidAt),
      r.outcome,
      r.closeReason,
      r.lastBackOutReason,
      r.mode,
      r.bidders,
      dollars(r.lowestBidCents),
    ]
      .map(cell)
      .join(","),
  );
  return [PRICE_CSV_HEADER.join(","), ...lines].join("\n") + "\n";
}
