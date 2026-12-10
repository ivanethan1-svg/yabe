import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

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
  /** Set by Yabe staff. A suspended account is signed out and can't sign in. */
  suspendedAt: timestamp("suspended_at"),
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
    details: text("details"),
    /** Where the item goes. Used for shipping quotes, and for furniture pickup. */
    shipToZip: text("ship_to_zip").notNull(),
    status: listingStatus("status").notNull().default("open"),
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
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("deal_listing_idx").on(t.listingId),
    index("deal_buyer_idx").on(t.buyerId),
    index("deal_seller_idx").on(t.sellerId),
  ],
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
  (t) => [index("payment_deal_idx").on(t.dealId)],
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
    /** payment, refund, deal_closed, card_fee, stripe_fee, chargeback, chargeback_won, bank_payout, bank_payout_failed, transfer_reversal, other */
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
