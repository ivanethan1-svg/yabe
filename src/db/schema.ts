import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { LabelPrint, Parcel } from "../lib/label-rules";

/** A US street address, as carriers need it for labels. */
export type Address = {
  name: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  /** Sender's phone. USPS won't issue a label without one. */
  phone?: string;
};

// ---------------------------------------------------------------------------
// Accounts (shape required by Better Auth)
// ---------------------------------------------------------------------------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** Stripe Express account that receives this person's payouts as a seller. */
  stripeAccountId: text("stripe_account_id").unique(),
  /** True once Stripe says the account can receive transfers. */
  payoutsEnabled: boolean("payouts_enabled").notNull().default(false),
  /** Where this person ships from as a seller. Saved the first time they buy a label. */
  shipFrom: jsonb("ship_from").$type<Address>(),
  /** How this seller printed their last label (paper, label printer or QR code). Remembered for next time. */
  labelPrint: text("label_print").$type<LabelPrint>(),
  /** Set by Yabe staff. A suspended account is signed out and can't sign in. */
  suspendedAt: timestamp("suspended_at"),
  /**
   * Sales this person has been paid for as a seller. A seller's first few payouts
   * wait longer (NEW_SELLER_SALES in rules.ts), in case a card turns out to be stolen.
   */
  paidSales: integer("paid_sales").notNull().default(0),
  /**
   * How many returns or chargebacks (in 90 days) staff were last emailed about for this
   * person, so the daily job tells them once per new incident (see alertRepeatTrouble).
   */
  troubleAlerted: integer("trouble_alerted").notNull().default(0),
  /** Sign-in asks for a code from an authenticator app too. Required for Yabe staff (see admin.ts). */
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

/** Better Auth's two-factor plugin: the authenticator app secret and backup codes, both encrypted. */
export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** False until the first code from the app is checked. */
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until"),
  },
  (t) => [index("two_factor_user_idx").on(t.userId), index("two_factor_secret_idx").on(t.secret)],
);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Wanted listings
// ---------------------------------------------------------------------------

/**
 * open    – on the wanted board, any seller can accept
 * talking – one seller accepted and is chatting with the buyer
 * sold    – the deal finished
 * closed  – the buyer took it down
 */
export const listingStatus = pgEnum("listing_status", [
  "open",
  "talking",
  "sold",
  "closed",
]);

/**
 * The AI check of a new wanted post (see src/lib/moderation.ts).
 * pending – being checked; hidden from the board for up to 2 minutes, then shown anyway
 * clear   – passed, or AI screening is off
 * held    – the AI flagged it; hidden until staff approve or remove it
 */
export const listingScreening = pgEnum("listing_screening", ["pending", "clear", "held"]);

export const listing = pgTable(
  "listing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    buyerId: text("buyer_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    category: text("category").notNull(),
    priceCents: integer("price_cents").notNull(),
    condition: text("condition").notNull(),
    size: text("size"),
    /** Optional brand, so the same item can be grouped in price data. */
    brand: text("brand"),
    details: text("details"),
    /** Where the item goes. Used for shipping quotes, and for furniture pickup. */
    shipToZip: text("ship_to_zip").notNull(),
    status: listingStatus("status").notNull().default("open"),
    /**
     * "flat": sellers accept the price as is. "bids": priceCents is the starting price and
     * sellers bid down from it until biddingEndsAt; the buyer picks a bid (src/lib/bid-rules.ts).
     */
    mode: text("mode").notNull().default("flat"),
    /** When bidding stops. Null for flat-price posts. Moved earlier when the buyer picks a bid. */
    biddingEndsAt: timestamp("bidding_ends_at"),
    screening: listingScreening("screening").notNull().default("clear"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("listing_status_created_idx").on(t.status, t.createdAt),
    index("listing_buyer_idx").on(t.buyerId),
  ],
);

// ---------------------------------------------------------------------------
// Deals: one seller working with one buyer on a listing
// ---------------------------------------------------------------------------

/**
 * talking    – chatting and swapping photos; either side can back out
 * confirmed  – both sides confirmed; next the buyer is charged (stage 3)
 * paid       – buyer charged, Yabe holds the money; seller ships or hands over
 * shipped    – in transit
 * delivered  – arrived; buyer has 3 days to report a problem
 * disputed   – buyer reported a problem; money stays on hold
 * returning  – staff decided on a return; the buyer ships it back with Yabe's label, then is refunded
 * completed  – seller paid out
 * cancelled  – someone backed out before payment
 * refunded   – Yabe staff refunded the buyer after a reported problem
 */
export const dealStage = pgEnum("deal_stage", [
  "talking",
  "confirmed",
  "paid",
  "shipped",
  "delivered",
  "disputed",
  "returning",
  "completed",
  "cancelled",
  "refunded",
]);

export const deal = pgTable(
  "deal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listing.id, { onDelete: "cascade" }),
    buyerId: text("buyer_id")
      .notNull()
      .references(() => user.id),
    sellerId: text("seller_id")
      .notNull()
      .references(() => user.id),
    /** The agreed price: the listing price when the seller accepted, or an accepted counter-offer. */
    priceCents: integer("price_cents").notNull(),
    stage: dealStage("stage").notNull().default("talking"),
    /** The bid the buyer picked, when the post took bids. Counter-offers are off on these deals. */
    bidId: uuid("bid_id").references(() => bid.id),
    /** A seller's counter-offer waiting for the buyer's answer, in cents. Null when none is pending. */
    counterCents: integer("counter_cents"),
    buyerConfirmedAt: timestamp("buyer_confirmed_at"),
    sellerConfirmedAt: timestamp("seller_confirmed_at"),
    confirmedAt: timestamp("confirmed_at"),
    /** Seller's ZIP when they accepted, used for the shipping quote and pickup distance. */
    shipFromZip: text("ship_from_zip"),
    /** The buyer's full address, collected by Stripe Checkout. */
    shipTo: jsonb("ship_to").$type<Address>(),
    /** Shipping the buyer pays, from Yabe's quote. 0 for local pickup. */
    shippingCents: integer("shipping_cents").notNull().default(0),
    paidAt: timestamp("paid_at"),
    shippedAt: timestamp("shipped_at"),
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    deliveredAt: timestamp("delivered_at"),
    completedAt: timestamp("completed_at"),
    cancelledById: text("cancelled_by_id").references(() => user.id),
    cancelledAt: timestamp("cancelled_at"),
    /** When staff were told this package seems lost (in transit too long). */
    lostFlaggedAt: timestamp("lost_flagged_at"),
    /** Payout attempts that failed. Staff are emailed when it reaches the alert level. */
    payoutFailures: integer("payout_failures").notNull().default(0),
    /** The buyer's bank disputed the card charge: "open", "won" or "lost". Payouts wait while open or lost. */
    chargeback: text("chargeback"),
    /** Stripe's id for that chargeback (du_...), for the staff link to Stripe. */
    chargebackDisputeId: text("chargeback_dispute_id"),
    /** When the buyer's bank opened the chargeback (Stripe told Yabe). For the staff Returns & chargebacks page. */
    chargebackOpenedAt: timestamp("chargeback_opened_at"),
    /** When the bank decided it (won or lost). */
    chargebackClosedAt: timestamp("chargeback_closed_at"),
    /**
     * After a lost chargeback on a deal whose seller was already paid, what staff decided:
     * "recovered" (seller at fault, payout taken back) or "absorbed" (Yabe takes the loss).
     */
    chargebackOutcome: text("chargeback_outcome"),
    /** What was taken back from the seller after a lost chargeback, in cents. */
    chargebackRecoveredCents: integer("chargeback_recovered_cents"),
    /**
     * The buyer said it's as described, but the seller is new so the payout waits
     * (NEW_SELLER_PAYOUT_DAYS). No problem can be reported after this.
     */
    receiptConfirmedAt: timestamp("receipt_confirmed_at"),
    /**
     * A return reached the seller. They get RETURN_INSPECTION_DAYS to check it before the
     * buyer is refunded (or to report that it isn't what they sent).
     */
    returnDeliveredAt: timestamp("return_delivered_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("deal_listing_idx").on(t.listingId),
    index("deal_buyer_idx").on(t.buyerId),
    index("deal_seller_idx").on(t.sellerId),
    // The daily job and the staff pages pick deals by where they stand.
    index("deal_stage_idx").on(t.stage),
  ],
);

/**
 * A seller's bid on a post that takes bids: one per seller per post, only ever lowered.
 * Bids can't be taken back. A bid is "picked" once a deal points at it (deal.bidId).
 */
export const bid = pgTable(
  "bid",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listing.id, { onDelete: "cascade" }),
    sellerId: text("seller_id")
      .notNull()
      .references(() => user.id),
    /** The item price the seller will sell for, in whole dollars (as cents). */
    cents: integer("cents").notNull(),
    shipFromZip: text("ship_from_zip").notNull(),
    /** Yabe's shipping quote from shipFromZip, fixed when the bid was placed or lowered. */
    shippingCents: integer("shipping_cents").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bid_listing_seller_idx").on(t.listingId, t.sellerId), index("bid_seller_idx").on(t.sellerId)],
);

export const message = pgTable(
  "message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    /** Null for Yabe's own system notes ("Jordan confirmed"). */
    senderId: text("sender_id").references(() => user.id),
    body: text("body"),
    /** Storage key of an attached photo, served through /api/photos/[id]. */
    photoKey: text("photo_key"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("message_deal_created_idx").on(t.dealId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Money: what the buyer paid, held until it's transferred to the seller
// ---------------------------------------------------------------------------

/**
 * pending   – Stripe Checkout opened, not paid yet
 * succeeded – the buyer paid; Yabe holds the money
 * expired   – the checkout page timed out unpaid
 * refunded  – the money went back to the buyer
 */
export const paymentStatus = pgEnum("payment_status", ["pending", "succeeded", "expired", "refunded"]);

export const payment = pgTable(
  "payment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    checkoutSessionId: text("checkout_session_id").notNull().unique(),
    paymentIntentId: text("payment_intent_id"),
    chargeId: text("charge_id"),
    itemCents: integer("item_cents").notNull(),
    shippingCents: integer("shipping_cents").notNull(),
    protectionCents: integer("protection_cents").notNull(),
    /** What the buyer pays. Includes sales tax once they've paid (Stripe works out the tax on the Checkout page). */
    totalCents: integer("total_cents").notNull(),
    /** Sales tax Stripe Tax charged on this payment. Owed to the state, never Yabe's money. For the books. */
    taxCents: integer("tax_cents").notNull().default(0),
    /** The part of the refunds that was sales tax given back. For the books. */
    taxRefundedCents: integer("tax_refunded_cents").notNull().default(0),
    /** Where the tax was worked out for: the buyer's state and ZIP (shipping address, or billing for pickups). */
    taxState: text("tax_state"),
    taxPostalCode: text("tax_postal_code"),
    status: paymentStatus("status").notNull().default("pending"),
    /** Stripe transfer that paid the seller, once released. */
    transferId: text("transfer_id"),
    payoutCents: integer("payout_cents"),
    /** Yabe's seller fee kept from this sale, set when the seller is paid. For the books. */
    sellerFeeCents: integer("seller_fee_cents"),
    /** What Stripe charged Yabe to take this payment (its card fee), from Stripe's records. For the books. */
    stripeFeeCents: integer("stripe_fee_cents"),
    refundId: text("refund_id"),
    /** Cents refunded so far. Equal to totalCents for a full refund. */
    refundedCents: integer("refunded_cents").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("payment_deal_idx").on(t.dealId),
    // Stripe's messages name a payment by these ids.
    index("payment_intent_idx").on(t.paymentIntentId),
    index("payment_charge_idx").on(t.chargeId),
  ],
);

// ---------------------------------------------------------------------------
// Shipping labels Yabe bought (through Shippo)
// ---------------------------------------------------------------------------

export const shipment = pgTable(
  "shipment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    /** Shippo transaction id, or null when the seller entered their own tracking number. */
    shippoTransactionId: text("shippo_transaction_id").unique(),
    carrier: text("carrier").notNull(),
    service: text("service"),
    trackingNumber: text("tracking_number").notNull(),
    trackingUrl: text("tracking_url"),
    labelCostCents: integer("label_cost_cents"),
    signatureRequired: boolean("signature_required").notNull().default(false),
    /** A return label: from the buyer back to the seller. */
    isReturn: boolean("is_return").notNull().default(false),
    /** Latest carrier status, e.g. TRANSIT or DELIVERED. */
    trackingStatus: text("tracking_status"),
    /** How the label was made: paper, label printer, or a USPS QR code shown at the counter. */
    labelPrint: text("label_print").$type<LabelPrint>(),
    /** The box and weight the label was bought for. */
    parcel: jsonb("parcel").$type<Parcel>(),
    /** When the seller was reminded that USPS hadn't scanned the package yet. */
    noScanRemindedAt: timestamp("no_scan_reminded_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("shipment_deal_idx").on(t.dealId), index("shipment_tracking_idx").on(t.trackingNumber)],
);

export const disputeStatus = pgEnum("dispute_status", ["open", "resolved"]);

export const dispute = pgTable(
  "dispute",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    openedById: text("opened_by_id")
      .notNull()
      .references(() => user.id),
    reason: text("reason").notNull(),
    status: disputeStatus("status").notNull().default("open"),
    /**
     * What Yabe staff decided: "seller" (seller paid), "buyer" (full refund, buyer keeps it),
     * "partial" (part refunded, seller paid the rest) or "return" (refund once it's sent back).
     */
    decision: text("decision"),
    /** Cents refunded to the buyer for a "partial" decision. */
    refundCents: integer("refund_cents"),
    /** For a "return": who pays the return label, "buyer" (taken off the refund) or "seller" (Yabe covers it). */
    returnPaidBy: text("return_paid_by"),
    /** For a "buyer" decision: whether the seller was at fault and charged the cancellation fee. */
    sellerAtFault: boolean("seller_at_fault"),
    /**
     * Who staff found at fault when the buyer got money back: "buyer", "seller" or "none" (nobody,
     * e.g. the carrier lost it). Null when the seller was paid in full or for a partial refund.
     */
    fault: text("fault"),
    /** Staff's explanation, shown to both sides in the chat. */
    outcome: text("outcome"),
    resolvedById: text("resolved_by_id").references(() => user.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at"),
  },
  (t) => [index("dispute_deal_idx").on(t.dealId)],
);

// ---------------------------------------------------------------------------
// Cancellation fees a seller owes when a deal falls through by their fault
// (didn't ship, item not as described). Taken out of their next payouts.
// ---------------------------------------------------------------------------

export const sellerCharge = pgTable(
  "seller_charge",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sellerId: text("seller_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The deal that fell through. One charge per deal. */
    dealId: uuid("deal_id")
      .notNull()
      .unique()
      .references(() => deal.id, { onDelete: "cascade" }),
    amountCents: integer("amount_cents").notNull(),
    /** Taken so far out of later payouts. The charge is settled when this equals amountCents. */
    collectedCents: integer("collected_cents").notNull().default(0),
    reason: text("reason").notNull(),
    /** Staff can waive a charge; it then stops being collected. */
    waivedAt: timestamp("waived_at"),
    waivedById: text("waived_by_id").references(() => user.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    settledAt: timestamp("settled_at"),
  },
  (t) => [index("seller_charge_seller_idx").on(t.sellerId, t.settledAt)],
);

/** Each time part of a charge is taken out of a payout. */
export const sellerChargeCollection = pgTable(
  "seller_charge_collection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => sellerCharge.id, { onDelete: "cascade" }),
    /** The deal whose payout it came out of. */
    payoutDealId: uuid("payout_deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    amountCents: integer("amount_cents").notNull(),
    /**
     * Set when the fee was taken back from that earlier payout with a Stripe transfer
     * reversal (trr_...), because no new payout came along to take it from.
     */
    reversalId: text("reversal_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("seller_charge_collection_deal_idx").on(t.payoutDealId)],
);

// ---------------------------------------------------------------------------
// Emails waiting to go out. Saved in the same transaction as the change they
// describe, so an email is only sent for something that really happened, and
// a failed send is retried later instead of being lost.
// ---------------------------------------------------------------------------

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    /** Plain text paragraphs, separated by blank lines. */
    body: text("body").notNull(),
    /** Optional button link (a path on this site, like /deals/123) and its label. */
    linkPath: text("link_path"),
    linkLabel: text("link_label"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("email_outbox_unsent_idx").on(t.sentAt, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Rate limits (shared by every server instance, unlike in-memory counters)
// ---------------------------------------------------------------------------

export const rateLimit = pgTable("rate_limit", {
  /** What is being limited and for whom, e.g. "sign-in:email:a@b.com". */
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: timestamp("window_start").notNull(),
});

// ---------------------------------------------------------------------------
// Reports and AI screening (see src/lib/moderation.ts)
// ---------------------------------------------------------------------------

/** What a report is about: a wanted post, a member, or one message or photo in a deal chat. */
export const reportTarget = pgEnum("report_target", ["listing", "member", "message"]);

/**
 * A case gathers every report about one thing, plus the AI's view of it.
 * new       – waiting for staff, not sorted by the AI (AI off, or it failed)
 * escalated – the AI thinks staff should look
 * dismissed – closed with no action, by the AI or by staff
 * actioned  – staff did something (removed, warned, suspended)
 */
export const caseStatus = pgEnum("case_status", ["new", "escalated", "dismissed", "actioned"]);

export const reportCase = pgTable(
  "report_case",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: reportTarget("target_type").notNull(),
    /** The listing id, member id or message id. */
    targetId: text("target_id").notNull(),
    /** The member it's about (the listing's buyer, the message's sender). */
    subjectUserId: text("subject_user_id").references(() => user.id, { onDelete: "cascade" }),
    listingId: uuid("listing_id").references(() => listing.id, { onDelete: "cascade" }),
    dealId: uuid("deal_id").references(() => deal.id, { onDelete: "cascade" }),
    /** "report" when members reported it; "screening" when the AI flagged it on its own. */
    source: text("source").notNull(),
    status: caseStatus("status").notNull().default("new"),
    urgent: boolean("urgent").notNull().default(false),
    /** The AI's verdict: violation, possible, fine or abusive_report. Null if the AI didn't look. */
    aiVerdict: text("ai_verdict"),
    aiCategory: text("ai_category"),
    /** One plain sentence for staff. */
    aiReason: text("ai_reason"),
    aiModel: text("ai_model"),
    /** True when the AI closed it without a person. Staff can reopen. */
    dismissedByAi: boolean("dismissed_by_ai").notNull().default(false),
    reopenedAt: timestamp("reopened_at"),
    /** What staff did: dismissed, approved, removed, warned, suspended. */
    decision: text("decision"),
    decisionNote: text("decision_note"),
    decidedById: text("decided_by_id").references(() => user.id),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("report_case_status_idx").on(t.status, t.createdAt),
    index("report_case_target_idx").on(t.targetType, t.targetId),
    index("report_case_subject_idx").on(t.subjectUserId),
    index("report_case_deal_idx").on(t.dealId),
    // At most one open case per thing, so repeat reports pile onto it.
    uniqueIndex("report_case_one_open_idx")
      .on(t.targetType, t.targetId)
      .where(sql`status in ('new', 'escalated')`),
  ],
);

export const report = pgTable(
  "report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => reportCase.id, { onDelete: "cascade" }),
    reporterId: text("reporter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    targetType: reportTarget("target_type").notNull(),
    targetId: text("target_id").notNull(),
    /** banned_item, scam, counterfeit, harassment or other. */
    reason: text("reason").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // One report per person per thing.
    uniqueIndex("report_once_idx").on(t.reporterId, t.targetType, t.targetId),
    index("report_case_idx").on(t.caseId),
    index("report_created_idx").on(t.createdAt),
  ],
);

/** Every call to the AI, with what it cost. Feeds the staff dashboard and the monthly budget cap. */
export const aiCheck = pgTable(
  "ai_check",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** listing, report or photo. */
    kind: text("kind").notNull(),
    caseId: uuid("case_id").references(() => reportCase.id, { onDelete: "set null" }),
    targetId: text("target_id"),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** US dollars, to the millionth. */
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    verdict: text("verdict"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("ai_check_created_idx").on(t.createdAt)],
);

/** Site settings staff change from /admin, e.g. the AI switch. */
export const appSetting = pgTable("app_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedById: text("updated_by_id").references(() => user.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Who on staff did what, and when: AI switch changes, warnings, report decisions. */
export const staffLog = pgTable(
  "staff_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null when Yabe did it on its own (e.g. the budget cap stepped the AI down). */
    staffId: text("staff_id").references(() => user.id),
    action: text("action").notNull(),
    detail: text("detail").notNull(),
    memberId: text("member_id").references(() => user.id, { onDelete: "set null" }),
    caseId: uuid("case_id").references(() => reportCase.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("staff_log_created_idx").on(t.createdAt), index("staff_log_member_idx").on(t.memberId)],
);

export type ReportCase = typeof reportCase.$inferSelect;
export type CaseStatus = (typeof caseStatus.enumValues)[number];
export type ReportTarget = (typeof reportTarget.enumValues)[number];

// The books: one row for every money event, written as it happens (or found
// by the daily Stripe sync). Each row carries its own balanced journal lines,
// so the daily Business Central entry is just these lines added up. Rows are
// never changed or deleted: a correction is a new row.
// ---------------------------------------------------------------------------

/** One line of a journal entry. Amounts in cents; exactly one side is non-zero. */
export type JournalLine = { account: string; debit: number; credit: number };

export const moneyEntry = pgTable(
  "money_entry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** What makes the event unique, like "payment:ch_123" or "close:<deal id>". Stops double-recording. */
    key: text("key").notNull().unique(),
    /** payment, refund, deal_closed, card_fee, stripe_fee, chargeback, chargeback_won, bank_payout, bank_payout_failed, transfer_reversal, seller_clawback, seller_fee_reversal, other */
    kind: text("kind").notNull(),
    /** No foreign key on purpose: the books outlive anything deleted from the site. */
    dealId: uuid("deal_id"),
    /** The Stripe object (charge, refund, transfer, payout, balance transaction). */
    stripeId: text("stripe_id"),
    /** How this changed Yabe's Stripe balance, in cents (+ in, - out). Checked against Stripe every day. */
    stripeCents: integer("stripe_cents").notNull(),
    lines: jsonb("lines").$type<JournalLine[]>().notNull(),
    /** For the deal-by-deal backup sheet. */
    memo: text("memo").notNull(),
    /** When it happened (Stripe's time for things found in Stripe). The journal day comes from this. */
    occurredAt: timestamp("occurred_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("money_entry_occurred_idx").on(t.occurredAt), index("money_entry_deal_idx").on(t.dealId)],
);

/** Something the daily checks found that a person should look at. */
export const moneyIssue = pgTable(
  "money_issue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** One issue per problem, so the same thing isn't raised every day. */
    key: text("key").notNull().unique(),
    message: text("message").notNull(),
    dealId: uuid("deal_id"),
    stripeId: text("stripe_id"),
    foundAt: timestamp("found_at").notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at"),
    resolvedById: text("resolved_by_id").references(() => user.id),
    resolution: text("resolution"),
  },
  (t) => [index("money_issue_open_idx").on(t.resolvedAt, t.foundAt)],
);

/** Each run of the Stripe sync, so staff can see how far the books are checked. */
export const moneySync = pgTable("money_sync", {
  id: serial("id").primaryKey(),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
  /** Stripe activity before this time has been read and checked. */
  coveredTo: timestamp("covered_to"),
  recorded: integer("recorded").notNull().default(0),
  issues: integer("issues").notNull().default(0),
  error: text("error"),
});

/** Every Stripe webhook received: stops double-processing and leaves a trail. */
export const stripeEvent = pgTable("stripe_event", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  receivedAt: timestamp("received_at").notNull().defaultNow(),
  processedAt: timestamp("processed_at"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
});

/** What staff did, and when. Never edited. */
export const staffAction = pgTable(
  "staff_action",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    staffId: text("staff_id")
      .notNull()
      .references(() => user.id),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("staff_action_created_idx").on(t.createdAt)],
);

export type User = typeof user.$inferSelect;
export type Dispute = typeof dispute.$inferSelect;
export type Payment = typeof payment.$inferSelect;
export type Deal = typeof deal.$inferSelect;
export type DealStage = (typeof dealStage.enumValues)[number];
export type Message = typeof message.$inferSelect;
export type Listing = typeof listing.$inferSelect;
export type ListingStatus = (typeof listingStatus.enumValues)[number];

// ---------------------------------------------------------------------------
// Price data: Yabe's own record of what buyers ask and what items really sell
// for, so staff can spot lowball posts and, later, suggest fair prices.
// Rows are only ever added.
// ---------------------------------------------------------------------------

/**
 * One step in a listing's price story. kind is one of PRICE_EVENT_KINDS in
 * src/lib/price-data-rules.ts: posted, accepted, countered, counter_accepted,
 * counter_declined, backed_out, unpaid_timeout, listing_closed, listing_removed.
 */
export const priceEvent = pgTable(
  "price_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listing.id, { onDelete: "cascade" }),
    dealId: uuid("deal_id").references(() => deal.id, { onDelete: "cascade" }),
    /** Who did it. Null when Yabe did it on its own (e.g. a payment deadline passed). */
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    /** The price in play: the posted price, the counter, or the deal price when it ended. */
    cents: integer("cents"),
    /** Why a post was closed or a deal ended (a key of the reason lists). */
    reason: text("reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("price_event_listing_idx").on(t.listingId, t.createdAt), index("price_event_kind_idx").on(t.kind, t.createdAt)],
);

/** Signed-in members (not the buyer) who opened a wanted post: one row per person per post. */
export const listingView = pgTable(
  "listing_view",
  {
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listing.id, { onDelete: "cascade" }),
    viewerId: text("viewer_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    views: integer("views").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.listingId, t.viewerId] })],
);

/** Staff access levels. Owners do everything; support handles members and deals; books sees the Money page only. */
export type StaffRole = "owner" | "support" | "books";

/**
 * People an owner invited to Yabe staff, by email. Someone becomes staff once an account
 * with this email is confirmed and has sign-in codes on. Removing the row ends their access.
 * The owners listed in ADMIN_EMAILS are not in this table and can't be removed in the app.
 */
export const staffMember = pgTable("staff_member", {
  /** Lower case. */
  email: text("email").primaryKey(),
  role: text("role").$type<StaffRole>().notNull(),
  invitedById: text("invited_by_id")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
