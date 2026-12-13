import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import {
  deal,
  dispute,
  listing,
  message,
  moneyIssue,
  payment,
  sellerCharge,
  sellerChargeCollection,
  shipment,
  user,
  type Address,
} from "@/db/schema";
import {
  autoCancelUnpaidDue,
  autoRefundDeadline,
  autoRefundUnshippedDue,
  autoReleaseDue,
  lostPackageDue,
  pickupAutoConfirmAt,
  pickupAutoConfirmDue,
  canResolveDispute,
  canCancelUnshipped,
  canHandOver,
  canConfirmPickup,
  canMarkDelivered,
  canMarkShipped,
  canPay,
  canReleaseByBuyer,
  canInspectReturn,
  canReportProblem,
  disputeDeadline,
  returnRefundDue,
  returnRefundDueAt,
  sellerChargeStale,
  isNewSeller,
  payoutDueAt,
  shipDeadline,
} from "./deal-rules";
import { bookDealClosed, bookPayment, bookRefund, bookSellerClawback, bookSellerFeeReversal, raiseIssue } from "./books";
import { check, DealError, expireOpenCheckouts, hasOpenChargeback, lockDeal, nameOf, note, OPEN_CHARGEBACK_BLOCK, type Tx } from "./deals";
import { emailAdmins, emailDealParty } from "./email";
import {
  BUYER_PROTECTION_LABEL,
  buyerProtectionFee,
  buyerTotal,
  cardFeeEstimate,
  formatMoney,
  SELLER_FEE_LABEL,
  sellerFaultFee,
  sellerFee,
  sellerPayout,
  withTax,
} from "./money";
import {
  AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS,
  CLAWBACK_REASON,
  DISPUTE_WINDOW_DAYS,
  isHighValue,
  isPickupOnly,
  LOST_PACKAGE_DAYS,
  NEW_SELLER_PAYOUT_DAYS,
  NEW_SELLER_SALES,
  PICKUP_ONLY_CATEGORIES as PICKUP_ONLY,
  PAY_WITHIN_HOURS,
  PAYOUT_FAILURES_BEFORE_ALERT,
  PICKUP_AUTO_CONFIRM_DAYS,
  PICKUP_CODE_TRIES_PER_HOUR,
  type ProblemKind,
  RETURN_INSPECTION_DAYS,
  SHIP_WITHIN_BUSINESS_DAYS,
  SHIPS_TO_COUNTRIES,
  STALE_SELLER_CHARGE_DAYS,
  TAX_CODE_BUYER_PROTECTION,
  TAX_CODE_ITEM,
  TAX_CODE_SHIPPING,
  UNCONFIRMED_PICKUP_REASON,
} from "./rules";
import { pickupCodeMatches } from "./pickup-code";
import { recordPriceEvent } from "./price-data";
import { defaultParcel } from "./shipping-quote";
import { buyLabel, LabelError, labelUrl, OverBudgetError, refundLabel, shippoConfigured, trackingStatus } from "./shippo";
import {
  BOX_EXTRA_COVERED_CENTS,
  isScanned,
  labelBudgetCents,
  SCANNED_STATUSES,
  noScanCancelAt,
  noScanCancelDue,
  noScanReminderDue,
  sameParcel,
  type LabelPrint,
  type Parcel,
} from "./label-rules";
import { stripeIsLive } from "./mode";
import { allowAttempt } from "./rate-limit";
import { getStripe } from "./stripe";

// How money moves (Stripe Connect, "separate charges and transfers"):
// 1. Both sides confirm, then the buyer pays on a Stripe Checkout page.
//    The charge lands in Yabe's Stripe balance: that's the hold.
// 2. When the buyer OKs the item, or 3 days after delivery with no problem
//    reported, Yabe transfers the price minus the seller fee (8%, $3 minimum),
//    and minus any cancellation fees the seller owes, to the seller's Express
//    account. Stripe pays it out to their bank.
// 3. Problems freeze the money until Yabe staff decide.

// ---------------------------------------------------------------------------
// Seller payouts setup
// ---------------------------------------------------------------------------

/**
 * What Stripe would otherwise ask the seller for ("your website", what they
 * sell). Their public Yabe page stands in for a website; Stripe rejects
 * localhost, so the link is only sent from a real https site.
 */
export function sellerProfileDefaults(userId: string, origin: string) {
  const product_description =
    "Sells pre-owned goods (sneakers, clothing, trading cards, electronics, collectibles and similar) " +
    "to buyers on the Yabe marketplace. Yabe takes payment and pays the seller after delivery.";
  const isPublic = origin.startsWith("https://") && !/\/\/(localhost|127\.)/.test(origin);
  return isPublic
    ? { product_description, business_url: `${origin}/sellers/${userId}` as string | undefined }
    : { product_description, business_url: undefined as string | undefined };
}

/**
 * Creates the seller's connected account if needed (Stripe Accounts v2, a
 * "recipient" that can receive transfers, with the Express dashboard) and
 * returns Stripe's onboarding link.
 */
export async function payoutSetupLink(userId: string, origin: string) {
  const stripe = getStripe();
  const [u] = await db.select().from(user).where(eq(user.id, userId));
  if (!u) throw new DealError("Account not found.");
  let accountId = u.stripeAccountId;
  if (!accountId) {
    const create = (profile: ReturnType<typeof sellerProfileDefaults>, attempt: string) =>
      stripe.v2.core.accounts.create(
        {
          contact_email: u.email,
          display_name: u.name,
          identity: { country: "us" },
          dashboard: "express",
          defaults: {
            responsibilities: { fees_collector: "application", losses_collector: "application" },
            profile,
          },
          configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
          metadata: { yabe_user_id: u.id },
        },
        { idempotencyKey: `account-${u.id}-${attempt}` },
      );
    const profile = sellerProfileDefaults(u.id, origin);
    let account;
    try {
      account = await create(profile, "1");
    } catch (e) {
      // Stripe vets the website; if it refuses it, the seller can still sign up without one.
      if (!profile.business_url || (e as { code?: string }).code !== "url_invalid") throw e;
      account = await create({ ...profile, business_url: undefined }, "nourl");
    }
    accountId = account.id;
    await db.update(user).set({ stripeAccountId: accountId, updatedAt: new Date() }).where(eq(user.id, u.id));
  }
  const link = await stripe.v2.core.accountLinks.create({
    account: accountId,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        refresh_url: `${origin}/payouts?retry=1`,
        return_url: `${origin}/payouts?back=1`,
      },
    },
  });
  return link.url;
}

/** Whether Stripe lets Yabe send transfers to this account yet. */
async function accountCanReceive(accountId: string) {
  const a = await getStripe().v2.core.accounts.retrieve(accountId, { include: ["configuration.recipient"] });
  return a.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status === "active";
}

/** Re-reads the seller's account from Stripe. Returns whether payouts are ready. */
export async function refreshPayoutStatus(userId: string) {
  const [u] = await db.select().from(user).where(eq(user.id, userId));
  if (!u?.stripeAccountId) return false;
  const ready = await accountCanReceive(u.stripeAccountId);
  await db.update(user).set({ payoutsEnabled: ready, updatedAt: new Date() }).where(eq(user.id, u.id));
  return ready;
}

/** Webhook: account.updated (Stripe still sends this v1 event for v2 accounts). Re-checks via the API. */
export async function onAccountUpdated(accountId: string) {
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.stripeAccountId, accountId));
  if (u) await refreshPayoutStatus(u.id);
}

// ---------------------------------------------------------------------------
// Buyer pays
// ---------------------------------------------------------------------------

/**
 * Whether Stripe Tax is set up (Yabe's head office address saved in Stripe), so
 * Checkout can add sales tax. With a live key it must be: Yabe has to collect
 * Texas sales tax on every real order, so payments stop rather than go untaxed.
 * In test mode, checkout still works without it.
 */
export async function salesTaxReady() {
  const stripe = getStripe();
  const settings = await stripe.tax.settings.retrieve();
  if (!stripeIsLive()) {
    if (settings.status !== "active") console.warn("Stripe Tax isn't set up (no head office address in Stripe), so checkout charges no sales tax.");
    return settings.status === "active";
  }
  // Live: Stripe Tax only charges tax where Yabe is registered. Without an active Texas
  // registration it would quietly add $0 to every order, so payments stop instead.
  const regs = settings.status === "active" ? await stripe.tax.registrations.list({ status: "active", limit: 100 }) : null;
  const texas = regs?.data.some((r) => r.country === "US" && r.country_options.us?.state === "TX");
  if (!texas) throw new DealError("Payments are paused: sales tax isn't set up in Stripe yet. Contact Yabe support.");
  return true;
}

/** Opens a Stripe Checkout page for the buyer. Returns its URL. */
export async function startCheckout(dealId: string, buyerId: string, origin: string) {
  const tax = await salesTaxReady();
  return db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canPay(facts, role));
    if (await hasOpenChargeback(tx, buyerId)) throw new DealError(OPEN_CHARGEBACK_BLOCK);
    const [l] = await tx.select({ title: listing.title }).from(listing).where(eq(listing.id, d.listingId));
    const [buyer] = await tx.select({ email: user.email }).from(user).where(eq(user.id, buyerId));
    const protection = buyerProtectionFee(d.priceCents);
    const total = buyerTotal(d.priceCents, d.shippingCents);
    // Prices are before tax ("exclusive"): Stripe Tax adds tax on top for the buyer's address.
    const line = (name: string, cents: number, taxCode: string) => ({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: cents,
        ...(tax ? { tax_behavior: "exclusive" as const } : {}),
        product_data: { name, ...(tax ? { tax_code: taxCode } : {}) },
      },
    });
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      // Fill in the buyer's Yabe email so they don't have to type it again.
      ...(buyer?.email ? { customer_email: buyer.email } : {}),
      // Cards only: they settle right away, so Yabe can hold and release the money reliably.
      allowed_payment_method_types: ["card"],
      line_items: [
        line(l.title, d.priceCents, TAX_CODE_ITEM),
        ...(d.shippingCents > 0 ? [line("Shipping", d.shippingCents, TAX_CODE_SHIPPING)] : []),
        line(`Yabe buyer protection (${BUYER_PROTECTION_LABEL})`, protection, TAX_CODE_BUYER_PROTECTION),
      ],
      ...(tax ? { automatic_tax: { enabled: true } } : {}),
      payment_intent_data: { transfer_group: d.id, metadata: { deal_id: d.id } },
      // Over $500, the buyer's bank confirms the card (3D Secure, usually a code by text
      // or in the bank's app). If a confirmed card turns out to be stolen, the bank
      // carries that chargeback, not Yabe.
      ...(isHighValue(d.priceCents) ? { payment_method_options: { card: { request_three_d_secure: "any" as const } } } : {}),
      // The phone goes on shipping labels (USPS needs one for a return label from the buyer).
      ...(d.shippingCents > 0
        ? { shipping_address_collection: { allowed_countries: [...SHIPS_TO_COUNTRIES] }, phone_number_collection: { enabled: true } }
        : // Local pickup ships nowhere, so sales tax goes by the buyer's billing address.
          tax
          ? { billing_address_collection: "required" as const }
          : {}),
      metadata: { deal_id: d.id },
      client_reference_id: d.id,
      success_url: `${origin}/deals/${d.id}?paid=1`,
      cancel_url: `${origin}/deals/${d.id}`,
    });
    await tx.insert(payment).values({
      dealId: d.id,
      checkoutSessionId: session.id,
      itemCents: d.priceCents,
      shippingCents: d.shippingCents,
      protectionCents: protection,
      totalCents: total,
    });
    if (!session.url) throw new Error("Stripe did not return a checkout URL.");
    return session.url;
  });
}

/** Webhook: checkout.session.completed. Moves the deal to "paid" and holds the money. */
export async function onCheckoutCompleted(sessionId: string) {
  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ["payment_intent", "payment_intent.latest_charge.balance_transaction"],
  });
  if (session.payment_status !== "paid") return;
  const pi = session.payment_intent as Stripe.PaymentIntent | null;
  if (!pi) return;
  const chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);
  // Stripe's fee for this payment, when it's already settled (otherwise stripeFeeFor fills it in later).
  const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const bt = charge && typeof charge.balance_transaction === "object" ? charge.balance_transaction : null;
  const stripeFeeCents = bt && typeof bt.fee === "number" ? bt.fee : null;

  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(payment).where(eq(payment.checkoutSessionId, sessionId)).for("update");
    if (!p || p.status !== "pending") return; // unknown, or already handled
    const { d, facts } = await lockDeal(tx, p.dealId, null);
    const now = new Date();

    // Stripe must have charged exactly what Yabe asked for, in dollars, plus the
    // sales tax Stripe Tax added. Anything else (a deal already paid in another
    // tab, or a mismatch) is given back.
    const taxCents = session.total_details?.amount_tax ?? 0;
    const charged = session.amount_total ?? 0;
    const wrongAmount =
      (session.amount_subtotal ?? charged - taxCents) !== p.totalCents ||
      charged !== p.totalCents + taxCents ||
      taxCents < 0 ||
      session.currency !== "usd";
    if (wrongAmount) console.error(`Checkout ${sessionId} charged ${charged} ${session.currency} (tax ${taxCents}), expected ${p.totalCents} usd before tax`);
    if (d.stage !== "confirmed" || wrongAmount) {
      const refund = await stripe.refunds.create({ payment_intent: pi.id }, { idempotencyKey: `dup-${p.id}` });
      await tx
        .update(payment)
        .set({
          status: "refunded",
          paymentIntentId: pi.id,
          chargeId,
          refundId: refund.id,
          totalCents: charged,
          refundedCents: charged,
          taxCents,
          taxRefundedCents: taxCents,
          updatedAt: now,
        })
        .where(eq(payment.id, p.id));
      if (chargeId) {
        await bookPayment(tx, { dealId: d.id, chargeId, totalCents: charged, taxCents });
        await bookRefund(tx, { dealId: d.id, refundId: refund.id, amountCents: charged, taxCents, why: "paid twice or wrong amount" });
      }
      return;
    }

    const ship = session.collected_information?.shipping_details;
    // Stripe Tax uses the shipping address, or the billing address when nothing ships.
    const taxAddress = ship?.address ?? session.customer_details?.address;
    await tx
      .update(payment)
      .set({
        status: "succeeded",
        paymentIntentId: pi.id,
        chargeId,
        stripeFeeCents,
        totalCents: charged,
        taxCents,
        taxState: taxAddress?.state ?? null,
        taxPostalCode: taxAddress?.postal_code ?? null,
        updatedAt: now,
      })
      .where(eq(payment.id, p.id));
    const phone = session.customer_details?.phone?.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "") || undefined;
    const shipTo: Address | null =
      ship?.address?.line1 && ship.address.city && ship.address.state && ship.address.postal_code
        ? {
            name: ship.name,
            street1: ship.address.line1,
            ...(ship.address.line2 ? { street2: ship.address.line2 } : {}),
            city: ship.address.city,
            state: ship.address.state,
            zip: ship.address.postal_code,
            ...(phone ? { phone } : {}),
          }
        : null;
    await tx.update(deal).set({ stage: "paid", paidAt: now, shipTo, updatedAt: now }).where(eq(deal.id, d.id));
    if (chargeId) await bookPayment(tx, { dealId: d.id, chargeId, totalCents: charged, taxCents });
    else await raiseIssue(tx, `nocharge:${p.id}`, "Stripe reported a paid checkout without a charge, so it isn't in the books.", { dealId: d.id, stripeId: pi.id });
    const buyer = await nameOf(tx, d.buyerId);
    await note(
      tx,
      d.id,
      `${buyer} paid ${formatMoney(charged)}${taxCents ? ` (including ${formatMoney(taxCents)} sales tax)` : ""}. Yabe holds the money until delivery. ` +
        `The seller has ${SHIP_WITHIN_BUSINESS_DAYS} business days to ship or hand it over.`,
    );
    const by = shipDeadline(now).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "America/Chicago" });
    const pickup = isPickupOnly(facts.category);
    const newSeller = isNewSeller(await sellerPaidSales(tx, d.sellerId));
    await emailDealParty(
      tx,
      d.id,
      "seller",
      `${buyer} paid: ${pickup ? "hand it over" : "ship it"} by ${by}`,
      `${buyer} paid and Yabe is holding the money. ` +
        (pickup
          ? `Meet up and hand the item over by ${by}.`
          : `Ship by ${by}. Open the deal to get your prepaid label.`) +
        `\n\nYou're paid ${formatMoney(sellerPayout(d.priceCents))} ` +
        (newSeller
          ? `${NEW_SELLER_PAYOUT_DAYS} days after ${pickup ? "the pickup" : "delivery"} if no problem is reported. Your first ${NEW_SELLER_SALES} sales on Yabe have this longer wait.`
          : `when ${buyer} confirms it's as described, or ${DISPUTE_WINDOW_DAYS} days after ${pickup ? "the pickup" : "delivery"}.`),
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "Payment received",
      `You paid ${formatMoney(charged)}${taxCents ? ` (including ${formatMoney(taxCents)} sales tax)` : ""}. Yabe holds the money until you have the item. The seller has until ${by} to ${pickup ? "hand it over" : "ship"}. ` +
        `If they haven't by ${autoRefundDeadline(now).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "America/Chicago" })}, Yabe refunds you automatically.`,
    );
  });
}

/**
 * The buyer just came back from Checkout. Check their open sessions with Stripe
 * now instead of waiting for the webhook, so the page shows "paid" right away.
 * Safe to repeat: onCheckoutCompleted re-reads each session from Stripe.
 */
export async function reconcileCheckouts(dealId: string) {
  const pending = await db
    .select({ sessionId: payment.checkoutSessionId })
    .from(payment)
    .where(and(eq(payment.dealId, dealId), eq(payment.status, "pending")));
  for (const p of pending) await onCheckoutCompleted(p.sessionId);
}

/** Webhook: checkout.session.expired */
export async function onCheckoutExpired(sessionId: string) {
  await db
    .update(payment)
    .set({ status: "expired", updatedAt: new Date() })
    .where(and(eq(payment.checkoutSessionId, sessionId), eq(payment.status, "pending")));
}

// ---------------------------------------------------------------------------
// Shipping and delivery
// ---------------------------------------------------------------------------

export async function markShipped(dealId: string, sellerId: string, carrier: string, trackingNumber: string) {
  // With Shippo on, sellers ship with Yabe's label, which goes to the buyer's
  // address (and needs a signature over $500). A typed-in tracking number could
  // belong to any parcel delivered anywhere, which would start the payout clock.
  if (shippoConfigured()) throw new DealError("Ship with Yabe's prepaid label so delivery to the buyer can be tracked.");
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canMarkShipped(facts, role));
    const [used] = await tx.select({ id: shipment.id }).from(shipment).where(eq(shipment.trackingNumber, trackingNumber));
    if (used) throw new DealError("That tracking number is already used on another Yabe deal.");
    const now = new Date();
    await tx
      .update(deal)
      .set({ stage: "shipped", shippedAt: now, carrier, trackingNumber, updatedAt: now })
      .where(eq(deal.id, d.id));
    await tx.insert(shipment).values({ dealId: d.id, carrier, trackingNumber });
    const name = await nameOf(tx, sellerId);
    await note(tx, d.id, `${name} shipped it with ${carrier}, tracking ${trackingNumber}.`);
    await emailDealParty(tx, d.id, "buyer", "Your item shipped", `${name} shipped it with ${carrier}, tracking ${trackingNumber}.`);
  });
}

/**
 * The seller buys Yabe's prepaid label (Yabe pays for it from the shipping the
 * buyer paid). `box` is the seller's real box when it differs from Yabe's guess;
 * Yabe covers up to BOX_EXTRA_COVERED_CENTS more than the buyer paid for it.
 * Saves the seller's return address and print choice for next time.
 */
export async function buyYabeLabel(
  dealId: string,
  sellerId: string,
  from: Address,
  choice: { box?: Parcel; print?: LabelPrint } = {},
) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canMarkShipped(facts, role));
    if (!d.shipTo) throw new DealError("The buyer's address is missing. Contact Yabe support.");
    const guess = defaultParcel(facts.category);
    const parcel = choice.box ?? guess;
    const print = choice.print ?? "paper";
    const signature = isHighValue(d.priceCents);
    let label;
    try {
      const [me] = await tx.select({ email: user.email }).from(user).where(eq(user.id, sellerId));
      label = await buyLabel({
        from: { ...from, email: me.email },
        to: d.shipTo,
        parcel,
        signature,
        dealId: d.id,
        print,
        maxCostCents: labelBudgetCents(d.shippingCents, !sameParcel(parcel, guess)),
      });
    } catch (e) {
      if (e instanceof OverBudgetError) {
        throw new DealError(
          `A label for this box costs ${formatMoney(e.costCents)}. The buyer paid ${formatMoney(d.shippingCents)} for shipping, ` +
            `and Yabe covers up to ${formatMoney(BOX_EXTRA_COVERED_CENTS)} more. Try a smaller or lighter box, or contact Yabe support if the item won't fit.`,
        );
      }
      if (e instanceof LabelError) throw new DealError(`Couldn't buy the label: ${e.message}`);
      throw e;
    }
    const now = new Date();
    await tx.update(user).set({ shipFrom: from, labelPrint: print, updatedAt: now }).where(eq(user.id, sellerId));
    await tx.insert(shipment).values({
      dealId: d.id,
      shippoTransactionId: label.transactionId,
      carrier: label.carrier,
      service: label.service,
      trackingNumber: label.trackingNumber,
      trackingUrl: label.trackingUrl,
      labelCostCents: label.costCents,
      signatureRequired: signature,
      labelPrint: print,
      parcel,
    });
    await tx
      .update(deal)
      .set({ stage: "shipped", shippedAt: now, carrier: label.carrier, trackingNumber: label.trackingNumber, updatedAt: now })
      .where(eq(deal.id, d.id));
    const seller = await nameOf(tx, sellerId);
    await note(
      tx,
      d.id,
      `${seller} made a Yabe label: ${label.carrier} ${label.service}, tracking ${label.trackingNumber}` +
        (signature ? ". A signature is required on delivery." : ".") +
        " It's on its way once USPS scans it.",
    );
    const by = d.paidAt ? longDay(shipDeadline(d.paidAt)) : null;
    await emailDealParty(
      tx,
      d.id,
      "seller",
      print === "qr" ? "Your USPS QR code is ready" : "Your shipping label is ready",
      (print === "qr"
        ? "Open the deal to show the QR code at any Post Office counter. They print the label and stick it on for you."
        : "Open the deal to print the label. Tape it flat on the biggest side of the box and cover or remove any old labels.") +
        `\n\nThen drop it off at a Post Office${print === "qr" ? "" : ", a blue USPS box if it fits, or book a free USPS pickup at usps.com/pickup"}` +
        `${by ? ` by ${by}` : ""}. You're done when USPS scans it.` +
        `\n\nThe label is for a ${parcelText(parcel)} box. A bigger or heavier box can be charged extra by USPS.`,
      print === "qr" ? "Show the QR code" : "Print the label",
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "The seller made the shipping label",
      `${seller} made the ${label.carrier} label (tracking ${label.trackingNumber}). You'll get an email when USPS scans the package.` +
        (signature ? " Someone needs to sign for it on delivery." : ""),
      "Open the deal",
    );
  });
}

/** "14×10×6 in, 4 lb" */
export function parcelText(p: Parcel) {
  return `${p.inches.join("×")} in, ${p.lb} lb`;
}

function longDay(d: Date) {
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "America/Chicago" });
}

/**
 * The seller cancels their label before USPS has scanned it (wrong address, wrong
 * box). Shippo refunds the unused label and the deal goes back to "paid", so the
 * seller can make a new one. The ship-by date doesn't move.
 */
export async function cancelYabeLabel(dealId: string, sellerId: string) {
  await db.transaction(async (tx) => {
    const { d, role } = await lockDeal(tx, dealId, sellerId);
    if (role !== "seller") throw new DealError("Only the seller can cancel the label.");
    if (d.stage !== "shipped") throw new DealError("There's no label to cancel.");
    const [s] = await tx
      .select()
      .from(shipment)
      .where(and(eq(shipment.dealId, d.id), eq(shipment.isReturn, false), isNotNull(shipment.shippoTransactionId)))
      .for("update");
    if (!s) throw new DealError("There's no Yabe label to cancel.");
    const status = (await trackingStatus(s.carrier, s.trackingNumber).catch(() => null)) ?? s.trackingStatus;
    if (isScanned(status)) throw new DealError("USPS already scanned this package, so the label can't be cancelled.");
    await voidLabel(tx, s);
    const now = new Date();
    await tx
      .update(deal)
      .set({ stage: "paid", shippedAt: null, carrier: null, trackingNumber: null, lostFlaggedAt: null, updatedAt: now })
      .where(eq(deal.id, d.id));
    await note(tx, d.id, `${await nameOf(tx, sellerId)} cancelled the label (${s.carrier} ${s.trackingNumber}). A new one is needed to ship.`);
  });
}

/** Asks Shippo to refund an unused label and forgets it. */
async function voidLabel(tx: Tx, s: typeof shipment.$inferSelect) {
  try {
    await refundLabel(s.shippoTransactionId!);
  } catch (e) {
    if (e instanceof LabelError) throw new DealError(e.message);
    throw e;
  }
  // The refund shows on Shippo's bill, which is where label costs are booked from.
  await tx.delete(shipment).where(eq(shipment.id, s.id));
}

/**
 * A fresh download link for the label this person prints: the seller's label
 * to the buyer, or the buyer's return label back to the seller.
 */
export async function labelLinkFor(dealId: string, userId: string, qr = false) {
  if (!/^[0-9a-f-]{36}$/i.test(dealId)) return null;
  const [d] = await db.select().from(deal).where(eq(deal.id, dealId));
  if (!d || (d.buyerId !== userId && d.sellerId !== userId)) return null;
  const isReturn = d.buyerId === userId;
  if (isReturn && d.stage !== "returning") return null;
  const [row] = await db
    .select({ tx: shipment.shippoTransactionId })
    .from(shipment)
    .where(and(eq(shipment.dealId, dealId), eq(shipment.isReturn, isReturn), isNotNull(shipment.shippoTransactionId)));
  return row?.tx ? labelUrl(row.tx, qr) : null;
}

/**
 * Shippo says tracking changed. The webhook body isn't signed, so re-read the
 * status from Shippo before acting on it.
 */
export async function onTrackingUpdate(trackingNumber: string) {
  const [s] = await db.select().from(shipment).where(eq(shipment.trackingNumber, trackingNumber));
  // Only Yabe's own labels count: their address is the buyer's, so "delivered" means delivered to them.
  if (!s?.shippoTransactionId) return;
  await recheckShipment(s);
}

/** Re-reads one Yabe label's tracking from Shippo and acts on a delivery. */
async function recheckShipment(s: typeof shipment.$inferSelect) {
  const status = await trackingStatus(s.carrier, s.trackingNumber);
  await onCarrierStatus(s, status);
}

/** Saves a carrier status. Tells the buyer when USPS first scans the package, and acts on a delivery. */
async function onCarrierStatus(s: typeof shipment.$inferSelect, status: string | null) {
  const now = new Date();
  let firstScan = false;
  if (isScanned(status)) {
    // Only one caller (webhook or daily re-check) sees the package go from unscanned to scanned.
    const rows = await db
      .update(shipment)
      .set({ trackingStatus: status, updatedAt: now })
      .where(and(eq(shipment.id, s.id), or(isNull(shipment.trackingStatus), notInArray(shipment.trackingStatus, SCANNED_STATUSES))))
      .returning({ id: shipment.id });
    firstScan = rows.length > 0;
  }
  // "No status" (Shippo test mode, or a blip) never erases a status already seen.
  if (status !== null) await db.update(shipment).set({ trackingStatus: status, updatedAt: now }).where(eq(shipment.id, s.id));
  if (firstScan && !s.isReturn && status !== "DELIVERED") {
    await db.transaction(async (tx) => {
      await note(tx, s.dealId, `USPS scanned the package. It's on its way (tracking ${s.trackingNumber}).`);
      await emailDealParty(tx, s.dealId, "buyer", "Your item is on its way", `USPS has the package. Tracking: ${s.carrier} ${s.trackingNumber}.`, "Track it");
    });
  }
  if (status !== "DELIVERED") return;
  const done = s.isReturn ? markReturnDelivered(s.dealId) : markDelivered(s.dealId);
  await done.catch((e) => {
    if (!(e instanceof DealError)) throw e; // already handled: nothing to do
  });
}

/** Test mode: pretend USPS scanned the seller's package. */
export async function testScanPackage(dealId: string) {
  const [s] = await db
    .select()
    .from(shipment)
    .where(and(eq(shipment.dealId, dealId), eq(shipment.isReturn, false), isNotNull(shipment.shippoTransactionId)));
  if (!s) throw new DealError("There's no Yabe label on this deal.");
  await onCarrierStatus(s, "TRANSIT");
}

/** Test mode: the carrier delivers. Saves the status on Yabe's label too, as the real webhook would. */
export async function testDeliverPackage(dealId: string, isReturn = false) {
  const [s] = await db
    .select()
    .from(shipment)
    .where(and(eq(shipment.dealId, dealId), eq(shipment.isReturn, isReturn), isNotNull(shipment.shippoTransactionId)))
    .orderBy(desc(shipment.createdAt))
    .limit(1);
  if (s) await db.update(shipment).set({ trackingStatus: "DELIVERED", updatedAt: new Date() }).where(eq(shipment.id, s.id));
  await (isReturn ? markReturnDelivered(dealId) : markDelivered(dealId));
}

/**
 * Local pickup, the normal way: the seller types the code the buyer gave them at the
 * hand-over. That proves the buyer was there, so it counts as picked up at once and the
 * buyer's problem window starts.
 */
export async function handOverWithCode(dealId: string, sellerId: string, code: string) {
  // Counted before the check, so wrong guesses run out: 5 tries an hour against 10,000 codes.
  if (!(await allowAttempt(`pickup-code:${dealId}`, PICKUP_CODE_TRIES_PER_HOUR, 60 * 60))) {
    throw new DealError("Too many wrong codes. Wait an hour, or ask the buyer to confirm the pickup on their side.");
  }
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    // Also allowed after "handed over without a code": the buyer found their code later.
    if (!(d.stage === "shipped" && role === "seller" && isPickupOnly(facts.category))) check(canHandOver(facts, role));
    if (!pickupCodeMatches(d.id, code)) {
      throw new DealError("That's not the buyer's pickup code. Ask them to read it from their deal page.");
    }
    const now = new Date();
    if (!d.shippedAt) await tx.update(deal).set({ shippedAt: now }).where(eq(deal.id, d.id));
    await setDelivered(tx, d.id, `${await nameOf(tx, sellerId)} entered ${await nameOf(tx, d.buyerId)}'s pickup code, so it's picked up.`, now);
  });
}

/**
 * Local pickup without the buyer's code (they lost it, or their phone died). The buyer must
 * then confirm on their side. If they don't, Yabe staff decide: it never counts as picked
 * up on the seller's word alone.
 */
export async function markHandedOver(dealId: string, sellerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canHandOver(facts, role));
    const now = new Date();
    await tx.update(deal).set({ stage: "shipped", shippedAt: now, updatedAt: now }).where(eq(deal.id, d.id));
    const seller = await nameOf(tx, sellerId);
    const by = pickupAutoConfirmAt(now).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
    await note(
      tx,
      d.id,
      `${seller} says they handed it over in person, without the pickup code. ${await nameOf(tx, d.buyerId)}, confirm you picked it up ` +
        `(or report a problem if you didn't get it). If neither happens by ${by}, Yabe staff review it and decide.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      `${seller} says you have it`,
      `${seller} marked the item as handed over to you, without your pickup code. If you have it, confirm the pickup. If you didn't get it, report a problem. ` +
        `If you do neither by ${by}, Yabe staff review the deal and decide who gets the money.`,
      "Confirm or report",
    );
  });
}

/** Local pickup: the buyer confirms they have the item, which starts the 3-day problem window. */
export async function confirmPickup(dealId: string, buyerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canConfirmPickup(facts, role));
    await setDelivered(tx, d.id, `${await nameOf(tx, buyerId)} confirmed they picked it up.`);
  });
}

/** The carrier shows delivered. Called by tracking updates, and by the test-mode button. */
export async function markDelivered(dealId: string) {
  await db.transaction(async (tx) => {
    const { d, facts } = await lockDeal(tx, dealId, null);
    check(canMarkDelivered(facts));
    await setDelivered(tx, d.id, "The carrier shows it was delivered.");
  });
}

const shortDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });

/** How many sales the deal's seller has been paid for (for the new-seller payout wait). */
async function sellerPaidSales(tx: Tx, sellerId: string) {
  const [u] = await tx.select({ n: user.paidSales }).from(user).where(eq(user.id, sellerId));
  return u?.n ?? 0;
}

/** Whether staff suspended the deal's seller. Their payouts wait for staff (see releaseDuePayouts). */
async function sellerSuspended(tx: Tx, sellerId: string) {
  const [u] = await tx.select({ at: user.suspendedAt }).from(user).where(eq(user.id, sellerId));
  return Boolean(u?.at);
}

/** A line for the seller about their longer payout wait, when they're new. */
function newSellerLine(paidSales: number, payDay: Date) {
  return isNewSeller(paidSales)
    ? ` Your first ${NEW_SELLER_SALES} sales on Yabe are paid ${NEW_SELLER_PAYOUT_DAYS} days after delivery, so this one goes out on ${shortDay(payDay)}.`
    : "";
}

async function setDelivered(tx: Tx, dealId: string, why: string, now = new Date()) {
  await tx.update(deal).set({ stage: "delivered", deliveredAt: now, updatedAt: now }).where(eq(deal.id, dealId));
  const [{ sellerId }] = await tx.select({ sellerId: deal.sellerId }).from(deal).where(eq(deal.id, dealId));
  const sales = await sellerPaidSales(tx, sellerId);
  const until = disputeDeadline(now).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
  await note(
    tx,
    dealId,
    `${why} The buyer has ${DISPUTE_WINDOW_DAYS} days to report a problem, until ${until}. ` +
      (isNewSeller(sales)
        ? `The seller is new on Yabe, so they're paid on ${shortDay(payoutDueAt(now, sales))} if no problem is reported.`
        : "After that the seller is paid automatically."),
  );
  await emailDealParty(
    tx,
    dealId,
    "buyer",
    "Delivered: check your item",
    `${why} Check it over. If it's as described, tell Yabe to pay the seller. If something's wrong, report it by ${until}. After that the seller is paid automatically.`,
    "Check and confirm",
  );
  await emailDealParty(
    tx,
    dealId,
    "seller",
    "Delivered",
    isNewSeller(sales)
      ? `${why} The buyer has until ${until} to report a problem.${newSellerLine(sales, payoutDueAt(now, sales))}`
      : `${why} You're paid when the buyer confirms it's as described, or automatically after ${until} if they don't report a problem.`,
  );
}

// ---------------------------------------------------------------------------
// Paying the seller, problems and refunds
// ---------------------------------------------------------------------------

/**
 * Pays the seller. `refundedCents` is what the buyer got back in a partial
 * refund: the seller is then paid as if the price were that much lower.
 * Cancellation fees the seller owes from earlier deals come out of it first.
 */
async function releaseToSeller(tx: Tx, dealId: string, why: string, refundedCents = 0) {
  const [d] = await tx.select().from(deal).where(eq(deal.id, dealId));
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, dealId), eq(payment.status, "succeeded")))
    .for("update");
  if (!p) throw new Error(`Deal ${dealId} has no successful payment to release.`);
  if (p.transferId) return; // already paid out
  if (d.chargeback === "open" || d.chargeback === "lost") {
    throw new DealError("The buyer's bank is disputing this payment, so Yabe can't pay it out yet.");
  }
  const [seller] = await tx.select().from(user).where(eq(user.id, d.sellerId));
  if (!seller.stripeAccountId) throw new DealError("The seller hasn't set up payouts yet.");

  await stripeFeeFor(tx, p); // for the books
  const earned = sellerPayout(d.priceCents - refundedCents);
  const owedFees = await collectSellerCharges(tx, d.sellerId, d.id, earned);
  const amount = earned - owedFees;
  const now = new Date();
  let transferId: string | null = null;
  // A transfer for this deal that went through but wasn't saved (the database step
  // failed after Stripe's) must never be sent a second time.
  const earlier = amount > 0 ? await existingTransfer(d.id) : null;
  if (earlier && earlier.amount !== amount) {
    const msg = `Stripe already has a ${formatMoney(earlier.amount)} transfer for this deal that Yabe didn't record, and now it would send ${formatMoney(amount)}. Yabe stopped so the seller isn't paid twice.`;
    await raiseIssue(db, `transfer-mismatch:${d.id}`, msg, { dealId: d.id, stripeId: earlier.id });
    throw new DealError(msg);
  }
  if (earlier) {
    transferId = earlier.id;
  } else if (amount > 0) {
    const transfer = await getStripe().transfers.create(
      {
        amount,
        currency: "usd",
        destination: seller.stripeAccountId,
        transfer_group: d.id,
        ...(p.chargeId ? { source_transaction: p.chargeId } : {}),
        metadata: { deal_id: d.id },
      },
      { idempotencyKey: `payout-${p.id}` },
    );
    transferId = transfer.id;
  }
  await tx
    .update(payment)
    .set({ transferId, payoutCents: amount, sellerFeeCents: sellerFee(d.priceCents - refundedCents), updatedAt: now })
    .where(eq(payment.id, p.id));
  await bookDealClosed(
    tx,
    d.id,
    { transferId, transferCents: amount, sellerFeeCents: sellerFee(d.priceCents - refundedCents), cancellationFeesCents: owedFees },
    `Seller paid ${formatMoney(amount)}`,
  );
  await tx.update(deal).set({ stage: "completed", completedAt: now, updatedAt: now }).where(eq(deal.id, d.id));
  await tx.update(listing).set({ status: "sold", updatedAt: now }).where(eq(listing.id, d.listingId));
  await tx.update(user).set({ paidSales: sql`${user.paidSales} + 1` }).where(eq(user.id, d.sellerId));
  const feeNote = owedFees ? ` (${formatMoney(owedFees)} went to cancellation fees owed from earlier deals)` : "";
  await note(tx, d.id, `${why} ${formatMoney(amount)} was sent to ${seller.name}${feeNote}.`);
  const parts =
    (refundedCents
      ? `the ${formatMoney(d.priceCents)} price, less the ${formatMoney(refundedCents)} refunded to the buyer, minus the Yabe fee (${SELLER_FEE_LABEL})`
      : `the ${formatMoney(d.priceCents)} price minus the Yabe fee (${SELLER_FEE_LABEL})`) +
    (owedFees ? `, minus ${formatMoney(owedFees)} in cancellation fees you owed from earlier deals` : "");
  await emailDealParty(
    tx,
    d.id,
    "seller",
    `You've been paid ${formatMoney(amount)}`,
    amount > 0
      ? `${why} Yabe sent ${formatMoney(amount)} (${parts}) to your payout account. Stripe usually moves it to your bank within a few business days.`
      : `${why} This sale's ${formatMoney(earned)} went to cancellation fees you owed from earlier deals, so nothing was sent this time.`,
  );
}

/** A transfer Stripe already made for this deal, if any. */
async function existingTransfer(dealId: string) {
  const list = await getStripe().transfers.list({ transfer_group: dealId, limit: 10 });
  return list.data.find((t) => t.metadata?.deal_id === dealId && !t.reversed) ?? null;
}

/**
 * Takes what the seller owes in cancellation fees (oldest first) out of a
 * payout of `upTo` cents. Returns the total taken.
 */
async function collectSellerCharges(tx: Tx, sellerId: string, payoutDealId: string, upTo: number) {
  const open = await tx
    .select()
    .from(sellerCharge)
    .where(and(eq(sellerCharge.sellerId, sellerId), isNull(sellerCharge.settledAt), isNull(sellerCharge.waivedAt)))
    .orderBy(asc(sellerCharge.createdAt))
    .for("update");
  let taken = 0;
  const now = new Date();
  for (const c of open) {
    const take = Math.min(c.amountCents - c.collectedCents, upTo - taken);
    if (take <= 0) break;
    taken += take;
    const collected = c.collectedCents + take;
    await tx.insert(sellerChargeCollection).values({ chargeId: c.id, payoutDealId, amountCents: take });
    await tx
      .update(sellerCharge)
      .set({ collectedCents: collected, settledAt: collected >= c.amountCents ? now : null })
      .where(eq(sellerCharge.id, c.id));
  }
  return taken;
}

/**
 * Cancellation fees no new payout has covered in STALE_SELLER_CHARGE_DAYS are taken back
 * from the seller's earlier payouts with Stripe transfer reversals, newest payout first.
 * Stripe can only take what's still in the seller's Stripe balance (not what already went
 * to their bank), so when it can't, staff are told once and the fee stays owed from the
 * seller's next payouts.
 */
export async function collectStaleSellerCharges(now = new Date()) {
  const cutoff = new Date(now.getTime() - STALE_SELLER_CHARGE_DAYS * 24 * 60 * 60 * 1000);
  const open = await db
    .select({ id: sellerCharge.id })
    .from(sellerCharge)
    .where(and(isNull(sellerCharge.settledAt), isNull(sellerCharge.waivedAt), lt(sellerCharge.createdAt, cutoff)));
  const out = outcome();
  for (const { id } of open) {
    try {
      if (await db.transaction((tx) => takeBackStaleCharge(tx, id, now))) out.done.push(id);
    } catch (e) {
      console.error(`Taking back seller fee ${id} failed`, e);
      out.failed.push(id);
    }
  }
  return out;
}

/** How many of the seller's most recent payouts Yabe tries to take an old fee back from. */
const FEE_REVERSAL_PAYOUTS = 5;

/** One stale fee: reverse what's owed from the seller's recent payouts. Returns whether any was taken. */
async function takeBackStaleCharge(tx: Tx, chargeId: string, now: Date) {
  const [c] = await tx.select().from(sellerCharge).where(eq(sellerCharge.id, chargeId)).for("update");
  if (!c || !sellerChargeStale(c, now)) return false;
  const owed = c.amountCents - c.collectedCents;
  const payouts = await tx
    .select({ dealId: payment.dealId, transferId: payment.transferId })
    .from(payment)
    .innerJoin(deal, eq(deal.id, payment.dealId))
    .where(and(eq(deal.sellerId, c.sellerId), isNotNull(payment.transferId)))
    .orderBy(desc(payment.updatedAt))
    .limit(FEE_REVERSAL_PAYOUTS);
  const stripe = getStripe();
  const clawback = c.reason === CLAWBACK_REASON;
  let taken = 0;
  let problem = payouts.length ? "" : "they have no earlier payouts to take it from";
  for (const pay of payouts) {
    if (taken >= owed) break;
    try {
      const t = await stripe.transfers.retrieve(pay.transferId!);
      const room = t.amount - (t.amount_reversed ?? 0);
      const take = Math.min(owed - taken, room);
      if (take <= 0) continue;
      const reversal = await stripe.transfers.createReversal(
        t.id,
        { amount: take, metadata: { deal_id: pay.dealId, seller_charge_id: c.id, reason: "stale_seller_fee" } },
        { idempotencyKey: `fee-reversal-${c.id}-${t.id}-${c.collectedCents + taken}` },
      );
      await tx
        .insert(sellerChargeCollection)
        .values({ chargeId: c.id, payoutDealId: pay.dealId, amountCents: reversal.amount, reversalId: reversal.id });
      await bookSellerFeeReversal(tx, { dealId: c.dealId, reversalId: reversal.id, amountCents: reversal.amount, clawback });
      taken += reversal.amount;
    } catch (e) {
      // Usually the seller's Stripe balance is empty (it went to their bank). Their other
      // payouts draw on the same balance, so stop here.
      problem = e instanceof Error ? e.message : String(e);
      break;
    }
  }
  const collected = c.collectedCents + taken;
  const settled = collected >= c.amountCents;
  if (taken > 0) {
    await tx
      .update(sellerCharge)
      .set({ collectedCents: collected, settledAt: settled ? now : null })
      .where(eq(sellerCharge.id, c.id));
    await note(tx, c.dealId, `${formatMoney(taken)} of the ${formatMoney(c.amountCents)} the seller owed was taken back from their earlier payouts.`);
    await emailDealParty(
      tx,
      c.dealId,
      "seller",
      `${formatMoney(taken)} taken back for a fee you owed`,
      `You owed Yabe ${formatMoney(c.amountCents)} for this deal (${c.reason.toLowerCase()}), and no new payout came along in ${STALE_SELLER_CHARGE_DAYS} days to take it from. ` +
        `So Yabe took ${formatMoney(taken)} back from your earlier payouts, from your Stripe balance.` +
        (settled ? " You're all square now." : ` The other ${formatMoney(c.amountCents - collected)} comes out of your next payout.`),
    );
  }
  if (!settled) {
    const seller = await nameOf(tx, c.sellerId);
    const message =
      `${seller} still owes ${formatMoney(c.amountCents - collected)} (${c.reason}) from ${STALE_SELLER_CHARGE_DAYS}+ days ago. ` +
      `No new payout covered it, and Stripe couldn't take it back from their earlier payouts: ${problem || "not enough left in them"}. ` +
      "Yabe keeps trying daily and takes it from their next payout. You can also contact them, pull it in Stripe (Connect > the seller > Pull funds), or waive it on their member page.";
    if (await raiseIssue(tx, `stale-fee:${c.id}`, message, { dealId: c.dealId })) {
      await emailAdmins(tx, "A seller owes Yabe a fee Stripe couldn't collect", message, { href: `/admin/members/${c.sellerId}`, label: "See the member" });
    }
  } else {
    await tx
      .update(moneyIssue)
      .set({ resolvedAt: now, resolution: "Collected automatically from the seller's earlier payouts." })
      .where(and(eq(moneyIssue.key, `stale-fee:${c.id}`), isNull(moneyIssue.resolvedAt)));
  }
  return taken > 0;
}

/**
 * What a deal that fell through really cost Yabe: the shipping labels it bought
 * (out and back) plus the card fee Stripe keeps when the buyer is refunded.
 */
async function dealCostsToYabe(tx: Tx, dealId: string) {
  const [labels] = await tx
    .select({ cents: sql<number>`coalesce(sum(${shipment.labelCostCents}), 0)::int` })
    .from(shipment)
    .where(and(eq(shipment.dealId, dealId), isNotNull(shipment.shippoTransactionId)));
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, dealId), isNotNull(payment.paymentIntentId)));
  const cardFee = p ? ((await stripeFeeFor(tx, p)) ?? cardFeeEstimate(p.totalCents)) : 0;
  return (labels?.cents ?? 0) + cardFee;
}

/**
 * Stripe's actual fee for a payment, for the books. Stripe often hasn't settled it
 * when the checkout webhook arrives, so it's looked up (and saved) when first needed.
 */
async function stripeFeeFor(tx: Tx, p: typeof payment.$inferSelect) {
  if (p.stripeFeeCents != null || !p.chargeId) return p.stripeFeeCents;
  try {
    const charge = await getStripe().charges.retrieve(p.chargeId, { expand: ["balance_transaction"] });
    const bt = charge.balance_transaction;
    const fee = bt && typeof bt === "object" ? bt.fee : null;
    if (fee != null) await tx.update(payment).set({ stripeFeeCents: fee }).where(eq(payment.id, p.id));
    return fee;
  } catch (e) {
    console.error(`Couldn't read Stripe's fee for payment ${p.id}`, e);
    return null;
  }
}

/**
 * The deal fell through because of the seller: they owe a cancellation fee
 * (5% of the price, at most $25, but never less than what the deal cost Yabe in
 * labels and card fees), taken out of their next payout. Returns the fee.
 */
async function chargeSellerAtFault(tx: Tx, d: typeof deal.$inferSelect, reason: string) {
  const amount = sellerFaultFee(d.priceCents, await dealCostsToYabe(tx, d.id));
  if (amount <= 0) return 0;
  const [row] = await tx
    .insert(sellerCharge)
    .values({ sellerId: d.sellerId, dealId: d.id, amountCents: amount, reason })
    .onConflictDoNothing()
    .returning();
  if (!row) return 0;
  await note(tx, d.id, `${await nameOf(tx, d.sellerId)} owes a ${formatMoney(amount)} cancellation fee, taken out of their next payout.`);
  return amount;
}

/** The seller's side of the cancellation-fee message, for emails. */
function faultFeeLine(fee: number) {
  return fee
    ? `\n\nBecause the deal fell through on your side, a ${formatMoney(fee)} cancellation fee comes out of your next payout. ` +
        "It's 5% of the price (at most $25), or what the deal cost Yabe in shipping labels and card fees if that's more."
    : "";
}

/**
 * Gives the buyer money back: everything they paid when `cents` is left out,
 * or just `cents`. Returns the payment and the amount refunded.
 */
async function refundBuyer(tx: Tx, dealId: string, idempotencyKey: string, cents?: number, reason = "refund") {
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, dealId), eq(payment.status, "succeeded")))
    .for("update");
  if (!p?.paymentIntentId) throw new Error(`Deal ${dealId} has no payment to refund.`);
  if (p.transferId) throw new DealError("The seller was already paid, so this can't be refunded here.");
  const amount = cents ?? p.totalCents - p.refundedCents;
  if (amount <= 0 || amount > p.totalCents - p.refundedCents) throw new Error(`Refund of ${amount} on deal ${dealId} is more than is left.`);
  await checkNothingRefundedElsewhere(p);
  const refund = await getStripe().refunds.create(
    { payment_intent: p.paymentIntentId, ...(cents !== undefined ? { amount } : {}), metadata: { deal_id: dealId, reason } },
    { idempotencyKey: `${idempotencyKey}-${p.id}` },
  );
  const refundedCents = p.refundedCents + amount;
  const full = refundedCents >= p.totalCents;
  // The sales tax part of this refund, in proportion (Stripe Tax lowers the tax it
  // reports the same way). A full refund gives back all the tax that's left.
  const taxLeft = p.taxCents - p.taxRefundedCents;
  const taxBack = full ? taxLeft : Math.min(taxLeft, p.totalCents ? Math.round((amount * p.taxCents) / p.totalCents) : 0);
  await tx
    .update(payment)
    .set({
      status: full ? "refunded" : "succeeded",
      refundId: refund.id,
      refundedCents,
      taxRefundedCents: p.taxRefundedCents + taxBack,
      updatedAt: new Date(),
    })
    .where(eq(payment.id, p.id));
  await bookRefund(tx, { dealId, refundId: refund.id, amountCents: amount, taxCents: taxBack, why: reason });
  return { p, amount };
}

/**
 * Before giving money back, make sure Stripe agrees with Yabe about what was
 * already refunded. If someone refunded in the Stripe dashboard, or an earlier
 * refund went through but wasn't saved, refunding again could pay the buyer twice.
 */
async function checkNothingRefundedElsewhere(p: typeof payment.$inferSelect) {
  if (!p.chargeId) return;
  const charge = await getStripe().charges.retrieve(p.chargeId);
  if (charge.amount_refunded === p.refundedCents) return;
  const msg =
    `Stripe shows ${formatMoney(charge.amount_refunded)} already refunded on this payment, but Yabe's records show ${formatMoney(p.refundedCents)}. ` +
    "Yabe stopped before refunding again. Check the payment in Stripe, then settle the deal by hand.";
  await raiseIssue(db, `refund-mismatch:${p.id}`, msg, { dealId: p.dealId, stripeId: p.chargeId });
  throw new DealError(msg);
}

/** The buyer says it's as described: pay the seller now. */
export async function confirmReceipt(dealId: string, buyerId: string, now = new Date()) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canReleaseByBuyer(facts, role));
    const buyer = await nameOf(tx, buyerId);
    const sales = await sellerPaidSales(tx, d.sellerId);
    const payDay = payoutDueAt(d.deliveredAt ?? now, sales);
    // A suspended seller isn't paid automatically: the buyer's confirmation is saved and
    // the daily job holds the payout for staff (see releaseDuePayouts).
    const suspended = await sellerSuspended(tx, d.sellerId);
    if (suspended || (isNewSeller(sales) && now < payDay)) {
      if (d.chargeback === "open" || d.chargeback === "lost") {
        throw new DealError("The buyer's bank is disputing this payment, so Yabe can't pay it out yet.");
      }
      // A new seller's payout waits even when the buyer is happy. The deal is done
      // for the buyer: no problem can be reported after this.
      // Confirmed before the carrier's scan: the buyer has it, so it counts as delivered now.
      const deliveredAt = d.deliveredAt ?? now;
      await tx
        .update(deal)
        .set({ stage: "delivered", deliveredAt, receiptConfirmedAt: now, updatedAt: now })
        .where(eq(deal.id, d.id));
      const line = suspended ? "" : newSellerLine(sales, payDay);
      await note(tx, d.id, `${buyer} confirmed it's as described.${line}`);
      if (suspended) return;
      await emailDealParty(
        tx,
        d.id,
        "seller",
        `${buyer} confirmed it's as described`,
        `${buyer} confirmed it's as described.${newSellerLine(sales, payDay)}`,
      );
      return;
    }
    await releaseToSeller(tx, d.id, `${buyer} confirmed it's as described.`);
  });
}

/**
 * `kind` "not_as_described" needs a photo of the problem from the buyer in the chat first
 * (sent after the item arrived), so a report can't be filed on words alone.
 */
export async function reportProblem(dealId: string, buyerId: string, reason: string, kind: ProblemKind = "not_received") {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canReportProblem(facts, role));
    if (kind === "not_as_described") {
      const since = d.deliveredAt ?? d.shippedAt ?? d.paidAt ?? d.createdAt;
      const [{ has }] = await tx
        .select({ has: sql<boolean>`count(*) > 0` })
        .from(message)
        .where(and(eq(message.dealId, d.id), eq(message.senderId, buyerId), isNotNull(message.photoKey), gte(message.createdAt, since)));
      if (!has) {
        throw new DealError("Add a photo of the problem in the chat first (the photo button under the messages), then report it here.");
      }
    }
    reason = `${kind === "not_as_described" ? "Not as described" : "Didn't get it"}: ${reason}`;
    const now = new Date();
    await tx.update(deal).set({ stage: "disputed", updatedAt: now }).where(eq(deal.id, d.id));
    await tx.insert(dispute).values({ dealId: d.id, openedById: buyerId, reason });
    const buyer = await nameOf(tx, buyerId);
    await note(
      tx,
      d.id,
      `${buyer} reported a problem: "${reason}". The money stays on hold while Yabe reviews ` +
        "the chat and photos. If a return is needed, whoever is at fault pays for it.",
    );
    await emailDealParty(
      tx,
      d.id,
      "seller",
      `${buyer} reported a problem`,
      `${buyer} reported a problem: "${reason}"\n\nThe money stays on hold while Yabe reviews the chat, photos and tracking. ` +
        "Reply in the deal chat with anything that helps, like photos from before you shipped.",
    );
    await emailAdmins(
      tx,
      "New problem to review on Yabe",
      `${buyer} reported a problem on a ${formatMoney(d.priceCents)} deal: "${reason}"`,
      { href: `/admin/deals/${d.id}`, label: "Review it" },
    );
  });
}

/** The seller didn't ship in time: the buyer cancels and gets a full refund. */
export async function cancelUnshipped(dealId: string, buyerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canCancelUnshipped(facts, role));
    await refundUnshipped(tx, d, `The seller didn't ship in time, so ${await nameOf(tx, buyerId)} cancelled.`, buyerId);
  });
}

/** Full refund for a deal that never shipped; the listing goes back on the board. */
async function refundUnshipped(tx: Tx, d: typeof deal.$inferSelect, why: string, cancelledById: string | null) {
  const { p } = await refundBuyer(tx, d.id, "refund");
  const now = new Date();
  await tx
    .update(deal)
    .set({ stage: "cancelled", cancelledById, cancelledAt: now, updatedAt: now })
    .where(eq(deal.id, d.id));
  await tx.update(listing).set({ status: "open", updatedAt: now }).where(eq(listing.id, d.listingId));
  await note(tx, d.id, `${why} ${formatMoney(p.totalCents)} was refunded and the listing is open again.`);
  await bookDealClosed(tx, d.id, {}, "Refunded: not shipped in time");
  const fee = await chargeSellerAtFault(tx, d, "Didn't ship in time");
  await emailDealParty(
    tx,
    d.id,
    "seller",
    "The deal was cancelled",
    `${why} The buyer got a full refund. Don't ship the item.${faultFeeLine(fee)}`,
  );
  await emailDealParty(
    tx,
    d.id,
    "buyer",
    `You've been refunded ${formatMoney(p.totalCents)}`,
    `${why} Yabe refunded everything you paid, ${formatMoney(p.totalCents)}. It usually shows on your card within 5 to 10 business days. Your listing is back on the wanted board.`,
  );
}

/**
 * How Yabe staff settle a reported problem:
 * - "seller":  the seller is paid as usual.
 * - "buyer":   everything the buyer paid is refunded; they keep the item (it never arrived, or isn't worth sending back).
 *              `sellerAtFault` charges the seller the cancellation fee (leave it off for a carrier loss).
 * - "partial": `refundCents` goes back to the buyer, who keeps the item; the seller is paid on the lower price.
 * - "return":  the buyer gets a prepaid label to send it back; once it's delivered to the seller they're refunded.
 *              `returnPaidBy` "buyer" means the buyer is at fault: Yabe keeps its fees and the shipping, and the
 *              label comes off the refund. "seller" means the seller is at fault: the buyer gets everything back,
 *              Yabe covers the label, and the seller is charged the cancellation fee.
 */
export type DisputeDecision =
  | { kind: "seller" }
  | { kind: "buyer"; sellerAtFault: boolean }
  | { kind: "partial"; refundCents: number }
  | { kind: "return"; returnPaidBy: "buyer" | "seller" };

/** `explanation` is posted in the deal chat and emailed to both sides. */
export async function resolveDispute(dealId: string, staffId: string, decision: DisputeDecision, explanation: string) {
  await db.transaction(async (tx) => {
    const { d, facts } = await lockDeal(tx, dealId, null);
    check(canResolveDispute(facts));
    if (staffId === d.buyerId || staffId === d.sellerId) {
      throw new DealError("You're the buyer or seller on this deal, so another staff member has to settle it.");
    }
    const [open] = await tx
      .select()
      .from(dispute)
      .where(and(eq(dispute.dealId, d.id), eq(dispute.status, "open")))
      .for("update");
    const now = new Date();
    const buyer = await nameOf(tx, d.buyerId);
    let record: Partial<typeof dispute.$inferInsert> = {};

    if (decision.kind === "seller") {
      await releaseToSeller(tx, d.id, `Yabe reviewed the problem and decided for the seller: ${explanation}`);
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        "Yabe reviewed your problem report",
        `Yabe reviewed the chat, photos and tracking and decided the seller should be paid.\n\n${explanation}`,
      );
    } else if (decision.kind === "buyer") {
      const { p } = await refundBuyer(tx, d.id, "dispute-refund", undefined, "dispute");
      await tx.update(deal).set({ stage: "refunded", updatedAt: now }).where(eq(deal.id, d.id));
      await bookDealClosed(tx, d.id, {}, "Refunded after a problem report");
      // The buyer can post a new listing if they still want one.
      await tx.update(listing).set({ status: "closed", updatedAt: now }).where(eq(listing.id, d.listingId));
      await note(tx, d.id, `Yabe reviewed the problem and refunded ${buyer} ${formatMoney(p.totalCents)}: ${explanation}`);
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        `You've been refunded ${formatMoney(p.totalCents)}`,
        `Yabe reviewed your problem report and refunded everything you paid, ${formatMoney(p.totalCents)}. ` +
          `It usually shows on your card within 5 to 10 business days.\n\n${explanation}`,
      );
      const fee = decision.sellerAtFault ? await chargeSellerAtFault(tx, d, "Problem report settled for the buyer") : 0;
      await emailDealParty(
        tx,
        d.id,
        "seller",
        "Yabe refunded the buyer",
        `Yabe reviewed ${buyer}'s problem report and refunded them, so this sale won't be paid out.${faultFeeLine(fee)}\n\n${explanation}`,
      );
      record = { sellerAtFault: decision.sellerAtFault, fault: decision.sellerAtFault ? "seller" : "none" };
    } else if (decision.kind === "partial") {
      const cents = decision.refundCents;
      if (!Number.isInteger(cents) || cents < 1_00 || cents >= d.priceCents) {
        throw new DealError(`A partial refund must be at least $1 and less than the ${formatMoney(d.priceCents)} price. For everything, choose a full refund.`);
      }
      // The price comes down by `cents`, so the sales tax on that part goes back too.
      const [paid] = await tx
        .select()
        .from(payment)
        .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")));
      const back = paid ? withTax(paid, cents) : cents;
      const taxNote = back > cents ? ` (including ${formatMoney(back - cents)} sales tax)` : "";
      await refundBuyer(tx, d.id, "dispute-partial", back, "dispute");
      await releaseToSeller(
        tx,
        d.id,
        `Yabe reviewed the problem: ${buyer} keeps the item and gets ${formatMoney(back)}${taxNote} back. ${explanation}`,
        cents,
      );
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        `You've been refunded ${formatMoney(back)}`,
        `Yabe reviewed your problem report. You keep the item and get ${formatMoney(back)}${taxNote} back. ` +
          `It usually shows on your card within 5 to 10 business days.\n\n${explanation}`,
      );
      record = { refundCents: cents };
    } else {
      if (d.returnDeliveredAt) throw new DealError("This item was already returned once. Choose to pay the seller, a partial refund or a full refund.");
      await startReturn(tx, d, decision.returnPaidBy, explanation);
      record = { returnPaidBy: decision.returnPaidBy, fault: decision.returnPaidBy };
    }

    if (open) {
      await tx
        .update(dispute)
        .set({ status: "resolved", decision: decision.kind, outcome: explanation, resolvedById: staffId, resolvedAt: now, ...record })
        .where(eq(dispute.id, open.id));
    }
  });
}

/** Buys a prepaid return label from the buyer's address back to the seller and moves the deal to "returning". */
async function startReturn(tx: Tx, d: typeof deal.$inferSelect, paidBy: "buyer" | "seller", explanation: string) {
  const [l] = await tx.select({ category: listing.category }).from(listing).where(eq(listing.id, d.listingId));
  if (isPickupOnly(l.category)) throw new DealError("Local pickups can't be returned by mail. Choose a refund instead.");
  if (!shippoConfigured()) throw new DealError("Return labels need Shippo switched on.");
  const [seller] = await tx.select().from(user).where(eq(user.id, d.sellerId));
  const [buyerRow] = await tx.select().from(user).where(eq(user.id, d.buyerId));
  if (!d.shipTo) throw new DealError("The buyer's address is missing, so Yabe can't make a return label.");
  if (!seller.shipFrom) throw new DealError("The seller's return address is missing, so Yabe can't make a return label.");
  if (!d.shipTo.phone) {
    throw new DealError("The carrier needs the buyer's phone number for a return label, and this deal doesn't have one. Choose a refund instead.");
  }
  // The same box the seller shipped it in, when known. Buyers rarely have a label printer, so it's a paper label.
  const [out] = await tx
    .select({ parcel: shipment.parcel })
    .from(shipment)
    .where(and(eq(shipment.dealId, d.id), eq(shipment.isReturn, false)));
  const parcel = out?.parcel ?? defaultParcel(l.category);
  let label;
  try {
    label = await buyLabel({
      from: { ...d.shipTo, email: buyerRow.email },
      to: seller.shipFrom,
      parcel,
      signature: isHighValue(d.priceCents),
      dealId: d.id,
      print: "paper",
    });
  } catch (e) {
    if (e instanceof LabelError) throw new DealError(`Couldn't buy the return label: ${e.message}`);
    throw e;
  }
  const now = new Date();
  await tx.insert(shipment).values({
    dealId: d.id,
    shippoTransactionId: label.transactionId,
    carrier: label.carrier,
    service: label.service,
    trackingNumber: label.trackingNumber,
    trackingUrl: label.trackingUrl,
    labelCostCents: label.costCents,
    signatureRequired: isHighValue(d.priceCents),
    isReturn: true,
    labelPrint: "paper",
    parcel,
  });
  await tx.update(deal).set({ stage: "returning", updatedAt: now }).where(eq(deal.id, d.id));
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")));
  const who =
    paidBy === "buyer"
      ? `The refund is the ${formatMoney(d.priceCents)} item price minus the ${formatMoney(label.costCents)} return label. ` +
        `Yabe keeps the ${formatMoney((p?.shippingCents ?? 0) + (p?.protectionCents ?? 0))} paid for shipping and buyer protection.`
      : "The refund is everything the buyer paid, and Yabe covers the return label.";
  const fee = paidBy === "seller" ? await chargeSellerAtFault(tx, d, "Item sent back: seller at fault") : 0;
  await note(
    tx,
    d.id,
    `Yabe reviewed the problem and decided the item goes back to the seller: ${explanation} ${who} ` +
      `${buyerRow.name} gets a prepaid label (${label.carrier}, tracking ${label.trackingNumber}) and is refunded once it's delivered back and the seller has had ${RETURN_INSPECTION_DAYS} days to check it.`,
  );
  await emailDealParty(
    tx,
    d.id,
    "buyer",
    "Send it back for your refund",
    `Yabe reviewed your problem report and decided on a return. Print the prepaid label from the deal page and send the item back. ` +
      `Once tracking shows the seller has it, they get ${RETURN_INSPECTION_DAYS} days to check it's what they sent, then you're refunded. ${who}\n\n${explanation}`,
    "Get the return label",
  );
  await emailDealParty(
    tx,
    d.id,
    "seller",
    "The item is coming back to you",
    `Yabe reviewed the problem report and decided the item goes back to you at your saved address. Once it arrives you have ${RETURN_INSPECTION_DAYS} days to check it's what you sent. The buyer is refunded after that, so this sale won't be paid out.${faultFeeLine(fee)}\n\n${explanation}`,
  );
}

/**
 * Tracking shows the return reached the seller. The refund waits RETURN_INSPECTION_DAYS so
 * the seller can check it's what they sent (not an empty box, a swapped item or new damage).
 */
export async function markReturnDelivered(dealId: string, now = new Date()) {
  await db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, null);
    if (d.stage !== "returning") throw new DealError("This deal isn't being returned.");
    if (d.returnDeliveredAt) return; // already told
    await tx.update(deal).set({ returnDeliveredAt: now, updatedAt: now }).where(eq(deal.id, d.id));
    const seller = await nameOf(tx, d.sellerId);
    const buyer = await nameOf(tx, d.buyerId);
    const by = shortDay(returnRefundDueAt(now));
    await note(
      tx,
      d.id,
      `The return was delivered back to ${seller}, who has ${RETURN_INSPECTION_DAYS} days (until ${by}) to check it's the item they sent, ` +
        `in the same condition. ${buyer} is refunded then, or sooner if ${seller} says it came back fine.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "seller",
      "The return was delivered: check it",
      `Tracking shows the item was delivered back to you. Open it and check it's the item you sent, in the same condition.\n\n` +
        `If it is, tell Yabe on the deal page, or do nothing: the buyer is refunded automatically on ${by}.\n\n` +
        `If it isn't (a different item, an empty box, or new damage), report it on the deal page before ${by} and add photos in the chat. ` +
        "Yabe then holds the refund and reviews it.",
      "Check the return",
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "Your return was delivered",
      `Tracking shows the seller has the item back. They have until ${by} to check it, then you're refunded.`,
    );
  });
}

/** The seller says the return came back as they sent it: refund the buyer now. */
export async function acceptReturn(dealId: string, sellerId: string) {
  await db.transaction(async (tx) => {
    const { d, role } = await lockDeal(tx, dealId, sellerId);
    check(canInspectReturn(d, role));
    if (d.chargeback === "open" || d.chargeback === "lost") {
      throw new DealError("The buyer's bank is disputing this payment, so Yabe staff will settle the refund.");
    }
    await refundReturn(tx, d, `${await nameOf(tx, sellerId)} checked the return and said it came back fine.`);
  });
}

/**
 * The seller says the return isn't what they sent. The refund waits and staff review it as a
 * new problem: they can pay the seller, refund part, or refund the buyer.
 */
export async function reportReturnProblem(dealId: string, sellerId: string, reason: string) {
  await db.transaction(async (tx) => {
    const { d, role } = await lockDeal(tx, dealId, sellerId);
    check(canInspectReturn(d, role));
    const now = new Date();
    await tx.update(deal).set({ stage: "disputed", updatedAt: now }).where(eq(deal.id, d.id));
    await tx.insert(dispute).values({ dealId: d.id, openedById: sellerId, reason: `Problem with the return: ${reason}` });
    const seller = await nameOf(tx, sellerId);
    await note(
      tx,
      d.id,
      `${seller} says the return isn't what they sent: "${reason}". The refund is on hold while Yabe reviews the chat, photos and tracking.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "The seller reported a problem with your return",
      `${seller} says the item that came back isn't what they sent: "${reason}"\n\n` +
        "Your refund is on hold while Yabe reviews the chat, photos and tracking. Reply in the deal chat with anything that helps, like photos of what you packed.",
    );
    await emailAdmins(
      tx,
      "A seller reported a problem with a return",
      `${seller} says the return on a ${formatMoney(d.priceCents)} deal isn't what they sent: "${reason}". The buyer's refund waits for your decision.`,
      { href: `/admin/deals/${d.id}`, label: "Review it" },
    );
  });
}

/** Refunds a return now, without waiting for the seller's check. Only the test tools use it. */
export async function finishReturn(dealId: string) {
  await db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, null);
    if (d.stage !== "returning") throw new DealError("This deal isn't being returned.");
    await refundReturn(tx, d, "The return was delivered back to the seller.");
  });
}

/**
 * Refunds the buyer for a return the seller has back: after the seller said it came back
 * fine, or once their RETURN_INSPECTION_DAYS to check it passed. `why` starts the chat note.
 */
async function refundReturn(tx: Tx, d: typeof deal.$inferSelect, why: string) {
  const [settled] = await tx
    .select()
    .from(dispute)
    .where(and(eq(dispute.dealId, d.id), eq(dispute.decision, "return")))
    .orderBy(desc(dispute.resolvedAt))
    .limit(1);
  const [label] = await tx
    .select()
    .from(shipment)
    .where(and(eq(shipment.dealId, d.id), eq(shipment.isReturn, true)));
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")));
  if (!p) throw new Error(`Deal ${d.id} has no payment to refund.`);
  const buyerAtFault = settled?.returnPaidBy === "buyer";
  const labelCost = buyerAtFault ? (label?.labelCostCents ?? 0) : 0;
  // Buyer at fault: Yabe keeps its fees and the shipping it already paid for,
  // and the sales tax charged on them.
  const kept = buyerAtFault ? withTax(p, p.shippingCents + p.protectionCents) : 0;
  const owed = Math.max(0, p.totalCents - p.refundedCents - kept - labelCost);
  if (owed > 0) await refundBuyer(tx, d.id, "return-refund", owed, "return");
  const now = new Date();
  await tx.update(deal).set({ stage: "refunded", updatedAt: now }).where(eq(deal.id, d.id));
  await bookDealClosed(tx, d.id, {}, buyerAtFault ? "Returned (buyer's side): refund less shipping and fees" : "Returned: full refund");
  await tx.update(listing).set({ status: "closed", updatedAt: now }).where(eq(listing.id, d.listingId));
  const buyer = await nameOf(tx, d.buyerId);
  await note(
    tx,
    d.id,
    `${why} ${buyer} was refunded ${formatMoney(owed)}` +
      (buyerAtFault
        ? ` (Yabe kept ${formatMoney(kept)} for shipping and buyer protection${p.taxCents ? " with their sales tax" : ""}, and ${formatMoney(labelCost)} for the return label was taken off).`
        : "."),
  );
  await emailDealParty(
    tx,
    d.id,
    "buyer",
    `You've been refunded ${formatMoney(owed)}`,
    `${why} Yabe refunded you ${formatMoney(owed)}` +
      (buyerAtFault
        ? `: the item price minus the ${formatMoney(labelCost)} return label. Shipping and the buyer protection fee aren't refunded when the return is on the buyer's side`
        : ", everything you paid") +
      ". It usually shows on your card within 5 to 10 business days.",
  );
  await emailDealParty(tx, d.id, "seller", "The buyer was refunded", `${why} The buyer was refunded ${formatMoney(owed)}, so this sale won't be paid out.`);
}

// ---------------------------------------------------------------------------
// Staff tools
// ---------------------------------------------------------------------------

/** Who staff decided a deal fell through because of. */
export type Fault = "none" | "buyer" | "seller";

/**
 * Staff end a deal at any point before the seller is paid. Before payment it's
 * just cancelled. After payment the buyer gets everything back, unless the
 * buyer is at fault: then Yabe keeps its fees and the shipping charge. A seller
 * at fault is charged the cancellation fee. The listing is taken down (the
 * buyer can post again).
 */
export async function staffCancelDeal(dealId: string, staffId: string, explanation: string, fault: Fault = "none") {
  await db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, null);
    if (staffId === d.buyerId || staffId === d.sellerId) {
      throw new DealError("You're the buyer or seller on this deal, so another staff member has to do this.");
    }
    if (d.stage === "completed" || d.stage === "cancelled" || d.stage === "refunded") {
      throw new DealError("This deal is already finished.");
    }
    const now = new Date();
    let refunded = 0;
    let kept = 0;
    let fee = 0;
    const paid = d.stage !== "talking" && d.stage !== "confirmed";
    if (paid && d.chargeback === "open") {
      throw new DealError("The buyer's bank is still deciding a chargeback on this payment. Wait for its decision, then end the deal.");
    }
    // A lost chargeback already gave the buyer their money back through their bank.
    const chargebackLost = paid && d.chargeback === "lost";
    if (chargebackLost) {
      await bookDealClosed(tx, d.id, { chargebackLost: true }, "Ended after a lost chargeback");
    } else if (paid) {
      const [p] = await tx
        .select()
        .from(payment)
        .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")));
      if (fault === "buyer" && p) {
        kept = Math.min(withTax(p, p.shippingCents + p.protectionCents), p.totalCents - p.refundedCents);
        const rest = p.totalCents - p.refundedCents - kept;
        if (rest > 0) refunded = (await refundBuyer(tx, d.id, "staff-refund", rest, "staff")).amount;
      } else {
        refunded = (await refundBuyer(tx, d.id, "staff-refund", undefined, "staff")).amount;
      }
      await bookDealClosed(tx, d.id, {}, `Ended by staff (${fault === "none" ? "no fault" : `${fault}'s side`})`);
    }
    if (paid && fault === "seller") fee = await chargeSellerAtFault(tx, d, "Deal ended by staff: seller at fault");
    await tx
      .update(deal)
      .set({ stage: paid ? "refunded" : "cancelled", cancelledById: staffId, cancelledAt: now, counterCents: null, updatedAt: now })
      .where(eq(deal.id, d.id));
    await tx.update(listing).set({ status: "closed", updatedAt: now }).where(eq(listing.id, d.listingId));
    await tx
      .update(dispute)
      .set({ status: "resolved", decision: "buyer", outcome: explanation, resolvedById: staffId, resolvedAt: now, sellerAtFault: fault === "seller", fault })
      .where(and(eq(dispute.dealId, d.id), eq(dispute.status, "open")));
    const what = !paid
      ? "Nothing was charged."
      : chargebackLost
        ? "The buyer's bank already returned their money in a chargeback."
      : `The buyer was refunded ${formatMoney(refunded)}.` +
        (kept ? ` Yabe kept ${formatMoney(kept)} for shipping and buyer protection, since the deal ended on the buyer's side.` : "");
    await note(tx, d.id, `Yabe staff ended this deal: ${explanation} ${what}`);
    for (const side of ["buyer", "seller"] as const) {
      await emailDealParty(
        tx,
        d.id,
        side,
        "Yabe ended this deal",
        `Yabe staff ended this deal. ${what}${side === "seller" && paid ? " Don't ship the item." : ""}` +
          `${side === "seller" ? faultFeeLine(fee) : ""}\n\n${explanation}`,
      );
    }
  });
  await expireOpenCheckouts(dealId);
}

// ---------------------------------------------------------------------------
// Card chargebacks (the buyer's bank disputes the charge)
// ---------------------------------------------------------------------------

async function dealForCharge(chargeId: string, paymentIntentId: string | null) {
  const [p] = await db
    .select({ dealId: payment.dealId, transferId: payment.transferId })
    .from(payment)
    .where(paymentIntentId ? eq(payment.paymentIntentId, paymentIntentId) : eq(payment.chargeId, chargeId));
  return p ?? null;
}

/** When the bank opened a chargeback, by Stripe's clock (now, if Stripe didn't say). */
const openedAt = (dispute: Stripe.Dispute) => (dispute.created ? new Date(dispute.created * 1000) : new Date());

/** Webhook: charge.dispute.created. Holds any payout, drafts the evidence in Stripe, and tells staff. */
export async function onChargebackOpened(dispute: Stripe.Dispute) {
  const pi = typeof dispute.payment_intent === "string" ? dispute.payment_intent : (dispute.payment_intent?.id ?? null);
  const charge = typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id;
  const p = await dealForCharge(charge, pi);
  // Stripe can send the dispute a second before it confirms the payment. Fail so Stripe sends it again
  // (an event still failing after an hour shows in the staff System check).
  if (!p) throw new Error(`Chargeback ${dispute.id}: no Yabe payment recorded for this charge yet`);
  // Fill in Stripe's evidence form from the deal. Not submitted now: staff can check it, and Stripe submits it on the due date.
  let drafted = false;
  try {
    await getStripe().disputes.update(dispute.id, { evidence: await chargebackEvidence(p.dealId), submit: false });
    drafted = true;
  } catch (e) {
    console.error(`Couldn't draft evidence for chargeback ${dispute.id}`, e);
  }
  await db.transaction(async (tx) => {
    await tx
      .update(deal)
      .set({
        chargeback: "open",
        chargebackDisputeId: dispute.id,
        chargebackOutcome: null,
        chargebackOpenedAt: openedAt(dispute),
        chargebackClosedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(deal.id, p.dealId));
    await emailAdmins(
      tx,
      "Chargeback on a Yabe deal",
      `The buyer's bank is disputing a ${formatMoney(dispute.amount)} charge (reason: ${dispute.reason}). ` +
        (p.transferId
          ? "The seller was already paid, so Stripe takes this from Yabe's balance if the bank sides with the buyer. If the seller turns out to be at fault, take their payout back from the deal page afterwards."
          : "The seller hasn't been paid, and Yabe now holds the payout until this is settled.") +
        (drafted
          ? " Yabe filled in the evidence in Stripe (item, address, tracking, the deal's history and chat). Check it in Stripe: Stripe sends it to the bank by itself on the due date, or press Submit sooner."
          : " Yabe couldn't fill in the evidence in Stripe this time: add it there (chat, photos, tracking) before Stripe's deadline."),
      { href: `/admin/deals/${p.dealId}`, label: "See the deal" },
    );
  });
}

/** Webhook: charge.dispute.closed. Records whether Yabe won. */
export async function onChargebackClosed(dispute: Stripe.Dispute) {
  const pi = typeof dispute.payment_intent === "string" ? dispute.payment_intent : (dispute.payment_intent?.id ?? null);
  const charge = typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id;
  const p = await dealForCharge(charge, pi);
  if (!p) throw new Error(`Chargeback ${dispute.id} closed: no Yabe payment recorded for this charge`);
  const won = dispute.status === "won" || dispute.status === "warning_closed";
  await db.transaction(async (tx) => {
    await tx
      .update(deal)
      .set({
        chargeback: won ? "won" : "lost",
        chargebackDisputeId: dispute.id,
        // Set when it opened; filled in here too in case the "opened" message never arrived.
        chargebackOpenedAt: sql`coalesce(${deal.chargebackOpenedAt}, ${openedAt(dispute).toISOString()}::timestamp)`,
        chargebackClosedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(deal.id, p.dealId));
    await emailAdmins(
      tx,
      `Chargeback ${won ? "won" : "lost"}`,
      won
        ? "The bank sided with Yabe. Any held payout goes out on the next daily run."
        : p.transferId
          ? "The bank sided with the buyer, and the seller was already paid. Decide on the deal page: if the seller was at fault, Yabe takes their payout back; if they did everything right, Yabe takes the loss."
          : "The bank sided with the buyer. Their money was returned to them, so don't pay this seller unless you decide otherwise.",
      { href: `/admin/deals/${p.dealId}`, label: "See the deal" },
    );
  });
}

const EVIDENCE_TEXT_LIMIT = 19_000; // Stripe allows 20,000 characters

/** The deal's facts, in the shape of Stripe's dispute evidence form. */
async function chargebackEvidence(dealId: string): Promise<Stripe.DisputeUpdateParams.Evidence> {
  const [d] = await db.select().from(deal).where(eq(deal.id, dealId));
  const [l] = await db.select().from(listing).where(eq(listing.id, d.listingId));
  const people = await db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, [d.buyerId, d.sellerId]));
  const buyer = people.find((u) => u.id === d.buyerId);
  const seller = people.find((u) => u.id === d.sellerId);
  const ships = await db.select().from(shipment).where(eq(shipment.dealId, dealId)).orderBy(asc(shipment.createdAt));
  const out = ships.find((s) => !s.isReturn);
  const chat = await db
    .select({ senderId: message.senderId, body: message.body, photo: message.photoKey, at: message.createdAt })
    .from(message)
    .where(eq(message.dealId, dealId))
    .orderBy(asc(message.createdAt), asc(message.id));
  const day = (t: Date | null) => (t ? t.toISOString().slice(0, 10) : null);
  const stamp = (t: Date | null) => (t ? t.toISOString().replace("T", " ").slice(0, 16) + " UTC" : "not yet");
  const who = (id: string | null) => (id === null ? "Yabe" : id === d.buyerId ? `Buyer (${buyer?.name})` : `Seller (${seller?.name})`);
  const a = d.shipTo;
  const address = a ? [a.name, a.street1, a.street2, `${a.city}, ${a.state} ${a.zip}`].filter(Boolean).join(", ") : null;

  const timeline = [
    `Yabe deal ${d.id}. The buyer posted a wanted listing for "${l.title}" and agreed on ${formatMoney(d.priceCents)} with the seller in Yabe's chat.`,
    `Buyer confirmed the deal: ${stamp(d.buyerConfirmedAt)}. Buyer paid: ${stamp(d.paidAt)}.`,
    isPickupOnly(l.category)
      ? `Local pickup. Seller marked it handed over: ${stamp(d.shippedAt)}. Picked up (the seller entered the buyer's pickup code, or the buyer confirmed): ${stamp(d.deliveredAt)}.`
      : `Shipped with a Yabe prepaid label to the buyer's checkout address: ${stamp(d.shippedAt)}. ` +
        (out ? `${out.carrier} tracking ${out.trackingNumber}, status "${out.trackingStatus ?? "unknown"}"${out.signatureRequired ? ", signature required on delivery" : ""}. ` : "") +
        `Delivered: ${stamp(d.deliveredAt)}.`,
    d.receiptConfirmedAt ? `The buyer confirmed in Yabe that the item was as described: ${stamp(d.receiptConfirmedAt)}.` : "",
    `Yabe's terms give the buyer ${DISPUTE_WINDOW_DAYS} days after delivery to report a problem to Yabe for a refund. ` +
      (d.stage === "completed" ? "The buyer did not report a problem in Yabe; the seller was paid." : `The deal is now "${d.stage}".`),
    "",
    "Deal chat between buyer and seller:",
  ]
    .filter((x) => x !== "")
    .join("\n");
  let transcript = chat.map((m) => `[${stamp(m.at)}] ${who(m.senderId)}: ${m.body ?? ""}${m.photo ? " [sent a photo]" : ""}`).join("\n");
  if (timeline.length + transcript.length > EVIDENCE_TEXT_LIMIT) {
    transcript = transcript.slice(0, EVIDENCE_TEXT_LIMIT - timeline.length - 40) + "\n[chat shortened]";
  }

  return {
    product_description: `${l.title} (${l.category}, condition: ${l.condition}). A physical item sold between two members of Yabe, an online marketplace, for ${formatMoney(d.priceCents)} plus shipping and Yabe's buyer protection fee.`,
    customer_name: a?.name ?? buyer?.name,
    customer_email_address: buyer?.email,
    ...(address ? { shipping_address: address, billing_address: address } : {}),
    ...(out ? { shipping_carrier: out.carrier, shipping_tracking_number: out.trackingNumber } : {}),
    ...(day(d.shippedAt) ? { shipping_date: day(d.shippedAt)! } : {}),
    refund_policy_disclosure: `Shown on yabeshop.com/terms, which the buyer accepted: the buyer has ${DISPUTE_WINDOW_DAYS} days after delivery to report a problem in Yabe, and Yabe refunds the buyer if the item is not as described or never arrives.`,
    uncategorized_text: `${timeline}\n${transcript}`,
  };
}

/** What staff decide after a lost chargeback on a deal whose seller was already paid. */
export type ChargebackOutcome = "recovered" | "absorbed";

/**
 * The buyer's bank won a chargeback and the seller was already paid. If the
 * seller was at fault, Yabe takes the payout back from the seller's Stripe
 * account (a transfer reversal). If Stripe can't (for example the account is
 * closed), the amount is owed from the seller's later payouts instead. If the
 * seller did everything right, Yabe takes the loss.
 */
export async function settleLostChargeback(dealId: string, staffId: string, outcome: ChargebackOutcome, explanation: string) {
  await db.transaction(async (tx) => {
    const { d } = await lockDeal(tx, dealId, null);
    if (staffId === d.buyerId || staffId === d.sellerId) throw new DealError("You're on this deal, so another staff member has to decide.");
    if (d.chargeback !== "lost") throw new DealError("There's no lost chargeback on this deal.");
    if (d.chargebackOutcome) throw new DealError("This chargeback was already settled.");
    const [p] = await tx.select().from(payment).where(and(eq(payment.dealId, d.id), isNotNull(payment.transferId)));
    if (!p?.transferId) throw new DealError("The seller wasn't paid for this deal, so there's nothing to take back. End the deal instead.");
    const paid = p.payoutCents ?? 0;
    const now = new Date();
    const seller = await nameOf(tx, d.sellerId);

    if (outcome === "absorbed") {
      await tx.update(deal).set({ chargebackOutcome: "absorbed", updatedAt: now }).where(eq(deal.id, d.id));
      await note(tx, d.id, `Yabe reviewed the chargeback and decided ${seller} did everything right, so ${seller} keeps the payout. ${explanation}`);
      return;
    }

    let recovered = 0;
    let owed = 0;
    try {
      const reversal = await getStripe().transfers.createReversal(
        p.transferId,
        { amount: paid, metadata: { deal_id: d.id, reason: "lost_chargeback" } },
        { idempotencyKey: `chargeback-clawback-${d.id}` },
      );
      recovered = reversal.amount;
      await bookSellerClawback(tx, { dealId: d.id, reversalId: reversal.id, amountCents: reversal.amount });
    } catch (e) {
      // Stripe couldn't take it from the seller's account: they owe it from later payouts.
      console.error(`Transfer reversal failed for deal ${d.id}`, e);
      const [row] = await tx
        .insert(sellerCharge)
        .values({ sellerId: d.sellerId, dealId: d.id, amountCents: paid, reason: CLAWBACK_REASON })
        .onConflictDoNothing()
        .returning({ id: sellerCharge.id });
      if (!row) {
        throw new DealError("Stripe couldn't take the payout back, and this deal already has a fee on the seller. Settle it by hand in Stripe.");
      }
      owed = paid;
      await raiseIssue(
        tx,
        `clawback-failed:${d.id}`,
        `Stripe couldn't take ${formatMoney(paid)} back from the seller after a lost chargeback (${e instanceof Error ? e.message : String(e)}). It's now owed from their later payouts.`,
        { dealId: d.id, stripeId: p.transferId },
      );
    }
    await tx
      .update(deal)
      .set({ chargebackOutcome: "recovered", chargebackRecoveredCents: recovered, updatedAt: now })
      .where(eq(deal.id, d.id));
    const what = recovered
      ? `${formatMoney(recovered)} was taken back from ${seller}'s payout account`
      : `${seller} owes ${formatMoney(owed)}, which comes out of their next payouts`;
    await note(tx, d.id, `The buyer's bank refunded the buyer, and Yabe decided the seller was at fault: ${what}. ${explanation}`);
    await emailDealParty(
      tx,
      d.id,
      "seller",
      "Your payout was taken back after a chargeback",
      `The buyer's bank refunded the buyer for this deal, and Yabe reviewed it and found the problem was on the seller's side. ` +
        (recovered
          ? `So Yabe took back the ${formatMoney(recovered)} it paid you for this sale, from your payout account.`
          : `So you owe the ${formatMoney(owed)} Yabe paid you for this sale. It comes out of your next payouts.`) +
        `\n\n${explanation}\n\nIf you think this is wrong, reply in the deal chat or contact Yabe.`,
    );
  });
}

// ---------------------------------------------------------------------------
// The daily job: nothing stays stuck
// ---------------------------------------------------------------------------

type Outcome = { done: string[]; failed: string[] };
const outcome = (): Outcome => ({ done: [], failed: [] });

/** Runs `step` for each deal in its own transaction, so one bad deal never blocks the rest. */
async function eachDeal(ids: string[], label: string, step: (tx: Tx, id: string) => Promise<boolean>) {
  const out = outcome();
  for (const id of ids) {
    try {
      const did = await db.transaction((tx) => step(tx, id));
      if (did) out.done.push(id);
    } catch (e) {
      console.error(`${label} failed for deal ${id}`, e);
      out.failed.push(id);
    }
  }
  return out;
}

/** Cancels deals the buyer didn't pay for within 48 hours of both confirming. */
export async function cancelUnpaidDeals(now = new Date()) {
  const cutoff = new Date(now.getTime() - PAY_WITHIN_HOURS * 60 * 60 * 1000);
  const due = await db.select({ id: deal.id }).from(deal).where(and(eq(deal.stage, "confirmed"), lt(deal.confirmedAt, cutoff)));
  const out = await eachDeal(due.map((r) => r.id), "Unpaid cancel", async (tx, id) => {
    const { d } = await lockDeal(tx, id, null);
    if (!autoCancelUnpaidDue(d, now)) return false;
    await tx.update(deal).set({ stage: "cancelled", cancelledAt: now, updatedAt: now }).where(eq(deal.id, d.id));
    await recordPriceEvent(tx, { listingId: d.listingId, dealId: d.id, kind: "unpaid_timeout", cents: d.priceCents, reason: "not_paid" });
    await tx
      .update(listing)
      .set({ status: "open", updatedAt: now })
      .where(and(eq(listing.id, d.listingId), eq(listing.status, "talking")));
    const why = `The buyer didn't pay within ${PAY_WITHIN_HOURS} hours, so the deal was cancelled.`;
    await note(tx, d.id, `${why} Nothing was charged, and the listing is open again.`);
    await emailDealParty(tx, d.id, "buyer", "Deal cancelled: not paid in time", `${why} Nothing was charged. Your listing is back on the wanted board.`);
    await emailDealParty(tx, d.id, "seller", "Deal cancelled: buyer didn't pay", `${why} Don't send the item.`);
    return true;
  });
  for (const id of out.done) await expireOpenCheckouts(id);
  return out;
}

/** Refunds buyers whose seller hasn't shipped 5 business days after payment. */
export async function refundUnshippedDeals(now = new Date()) {
  const due = await db.select({ id: deal.id }).from(deal).where(eq(deal.stage, "paid"));
  return eachDeal(due.map((r) => r.id), "Unshipped refund", async (tx, id) => {
    const { d } = await lockDeal(tx, id, null);
    if (!autoRefundUnshippedDue(d, now)) return false;
    if (d.chargeback === "open" || d.chargeback === "lost") return false; // staff decide (it's on their list)
    await refundUnshipped(
      tx,
      d,
      `The seller didn't ship or hand it over within ${AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS} business days, so Yabe cancelled the deal.`,
      null,
    );
    return true;
  });
}

/**
 * Local pickups the seller marked handed over without the buyer's code, and the buyer neither
 * confirmed nor reported within 3 days: staff decide. The money stays held until they do.
 */
export async function escalateUnconfirmedPickups(now = new Date()) {
  const rows = await db
    .select({ id: deal.id })
    .from(deal)
    .innerJoin(listing, eq(listing.id, deal.listingId))
    .where(and(eq(deal.stage, "shipped"), inArray(listing.category, [...PICKUP_ONLY])));
  return eachDeal(rows.map((r) => r.id), "Unconfirmed pickup", async (tx, id) => {
    const { d, facts } = await lockDeal(tx, id, null);
    if (!pickupAutoConfirmDue({ stage: d.stage, category: facts.category, shippedAt: d.shippedAt }, now)) return false;
    await tx.update(deal).set({ stage: "disputed", updatedAt: now }).where(eq(deal.id, d.id));
    const [seller, buyer] = await Promise.all([nameOf(tx, d.sellerId), nameOf(tx, d.buyerId)]);
    await tx.insert(dispute).values({
      dealId: d.id,
      openedById: d.sellerId,
      reason: `${UNCONFIRMED_PICKUP_REASON}: ${seller} marked it handed over without the pickup code, and ${buyer} didn't confirm or report a problem within ${PICKUP_AUTO_CONFIRM_DAYS} days.`,
    });
    await note(
      tx,
      d.id,
      `${buyer} didn't confirm the pickup or report a problem within ${PICKUP_AUTO_CONFIRM_DAYS} days, and there was no pickup code. ` +
        "The money stays on hold while Yabe staff review it. Both of you: reply here with anything that shows the hand-over happened (or didn't), like photos or messages.",
    );
    const body =
      `The pickup wasn't confirmed with the pickup code or by ${buyer}, so Yabe staff are reviewing the deal. The money stays on hold. ` +
      "Reply in the deal chat with anything that helps, like photos or messages from the meet-up.";
    await emailDealParty(tx, d.id, "buyer", "Yabe is reviewing your pickup", body, "Open the deal");
    await emailDealParty(tx, d.id, "seller", "Yabe is reviewing the pickup", body, "Open the deal");
    await emailAdmins(
      tx,
      "A pickup needs your decision",
      `${seller} marked a ${formatMoney(d.priceCents)} pickup as handed over without the buyer's code, and ${buyer} has said nothing for ${PICKUP_AUTO_CONFIRM_DAYS} days. Decide who gets the money.`,
      { href: `/admin/deals/${d.id}`, label: "Review it" },
    );
    return true;
  });
}

/**
 * Re-reads tracking for every Yabe label still on its way (to the buyer, or a
 * return to the seller), in case a Shippo message was missed. Packages in
 * transit for 14 days are flagged to staff once.
 */
export async function recheckShipments(now = new Date()) {
  const out = { delivered: outcome(), flagged: outcome() };
  if (shippoConfigured()) {
    const open = await db
      .select({ s: shipment })
      .from(shipment)
      .innerJoin(deal, eq(deal.id, shipment.dealId))
      .where(and(isNotNull(shipment.shippoTransactionId), inArray(deal.stage, ["shipped", "returning"])));
    for (const { s } of open) {
      try {
        const [before] = await db.select({ stage: deal.stage }).from(deal).where(eq(deal.id, s.dealId));
        if ((before.stage === "returning") !== s.isReturn) continue; // the other leg's label
        await recheckShipment(s);
        const [after] = await db.select({ stage: deal.stage }).from(deal).where(eq(deal.id, s.dealId));
        if (after.stage !== before.stage) out.delivered.done.push(s.dealId);
      } catch (e) {
        console.error(`Tracking re-check failed for deal ${s.dealId}`, e);
        out.delivered.failed.push(s.dealId);
      }
    }
  }
  const shipped = await db
    .select({ id: deal.id })
    .from(deal)
    .where(and(eq(deal.stage, "shipped"), lt(deal.shippedAt, new Date(now.getTime() - LOST_PACKAGE_DAYS * 24 * 60 * 60 * 1000))));
  out.flagged = await eachDeal(shipped.map((r) => r.id), "Lost package flag", async (tx, id) => {
    const { d, facts } = await lockDeal(tx, id, null);
    if (!lostPackageDue({ ...d, category: facts.category }, now)) return false;
    await tx.update(deal).set({ lostFlaggedAt: now }).where(eq(deal.id, d.id));
    await emailAdmins(
      tx,
      "A package may be lost",
      `A ${formatMoney(d.priceCents)} Yabe package has been in transit for ${LOST_PACKAGE_DAYS} days with no delivery (${d.carrier} ${d.trackingNumber}). ` +
        "The seller isn't paid until it's delivered. Check tracking, contact both sides, and end the deal with a refund if it's lost.",
      { href: `/admin/deals/${d.id}`, label: "See the deal" },
    );
    return true;
  });
  return out;
}

/**
 * Labels USPS never scanned. Once the ship-by date has passed the seller is
 * reminded; if USPS still hasn't scanned it by the day an unshipped deal would
 * be refunded (and at least a day after the reminder), the label is cancelled
 * and the buyer refunded, the same as a seller who never shipped.
 */
export async function handleUnscannedLabels(now = new Date()) {
  const out = { reminded: outcome(), cancelled: outcome() };
  if (!shippoConfigured()) return out;
  const rows = await db
    .select({ dealId: deal.id })
    .from(shipment)
    .innerJoin(deal, eq(deal.id, shipment.dealId))
    .where(
      and(
        eq(deal.stage, "shipped"),
        eq(shipment.isReturn, false),
        isNotNull(shipment.shippoTransactionId),
        or(isNull(shipment.trackingStatus), notInArray(shipment.trackingStatus, SCANNED_STATUSES)),
      ),
    );
  for (const { dealId } of rows) {
    let s: typeof shipment.$inferSelect | undefined;
    let status: string | null;
    try {
      [s] = await db
        .select()
        .from(shipment)
        .where(and(eq(shipment.dealId, dealId), eq(shipment.isReturn, false), isNotNull(shipment.shippoTransactionId)));
      if (!s) continue;
      // Read tracking fresh. If Shippo can't be reached, do nothing today rather than act on an old status.
      status = (await trackingStatus(s.carrier, s.trackingNumber)) ?? s.trackingStatus;
    } catch (e) {
      console.error(`No-scan check failed for deal ${dealId}`, e);
      out.reminded.failed.push(dealId);
      continue;
    }
    const label = s;
    const did = await eachDeal([dealId], "No-scan reminder", async (tx, id) => {
      const { d } = await lockDeal(tx, id, null);
      if (d.stage !== "shipped" || !d.paidAt) return false;
      const facts = { paidAt: d.paidAt, labelAt: label.createdAt, trackingStatus: status, remindedAt: label.noScanRemindedAt };
      if (!noScanReminderDue(facts, now)) return false;
      await tx.update(shipment).set({ noScanRemindedAt: now }).where(eq(shipment.id, label.id));
      const cancelOn = new Date(Math.max(noScanCancelAt(facts).getTime(), now.getTime() + 24 * 60 * 60 * 1000));
      await emailDealParty(
        tx,
        d.id,
        "seller",
        "USPS hasn't scanned your package yet",
        `The ship-by date has passed and USPS hasn't scanned the package (tracking ${label.trackingNumber}). ` +
          `Drop it off at a Post Office today, or book a USPS pickup. If USPS hasn't scanned it by ${longDay(cancelOn)}, ` +
          "Yabe cancels the label and refunds the buyer.\n\nIf you already dropped it off, it can take a day to show. Nothing else to do.",
        "Open the deal",
      );
      return true;
    });
    out.reminded.done.push(...did.done);
    out.reminded.failed.push(...did.failed);
    const cancelled = await eachDeal([dealId], "No-scan cancel", async (tx, id) => {
      const { d } = await lockDeal(tx, id, null);
      if (d.stage !== "shipped" || !d.paidAt) return false;
      const [fresh] = await tx.select().from(shipment).where(eq(shipment.id, label.id)).for("update");
      if (!fresh) return false;
      const facts = { paidAt: d.paidAt, labelAt: fresh.createdAt, trackingStatus: status, remindedAt: fresh.noScanRemindedAt };
      if (!noScanCancelDue(facts, now)) return false;
      if (d.chargeback === "open" || d.chargeback === "lost") return false; // staff decide (it's on their list)
      await voidLabel(tx, fresh).catch((e) => {
        // Shippo refused the refund: keep the label on record (its cost counts toward the seller's fee).
        if (!(e instanceof DealError)) throw e;
      });
      await refundUnshipped(tx, d, "USPS never scanned the package after the seller made the label, so Yabe cancelled the deal.", null);
      await emailAdmins(
        tx,
        "A deal was cancelled: label never scanned",
        `USPS never scanned the ${formatMoney(d.priceCents)} package (${fresh.carrier} ${fresh.trackingNumber}), so Yabe refunded the buyer and asked Shippo to refund the label. ` +
          "If the seller says they mailed it, check tracking: the buyer may still receive it.",
        { href: `/admin/deals/${d.id}`, label: "See the deal" },
      );
      return true;
    });
    out.cancelled.done.push(...cancelled.done);
    out.cancelled.failed.push(...cancelled.failed);
  }
  return out;
}

/** Refunds returns the seller had RETURN_INSPECTION_DAYS to check and didn't report a problem with. */
export async function refundInspectedReturns(now = new Date()) {
  const due = await db
    .select({ id: deal.id })
    .from(deal)
    .where(and(eq(deal.stage, "returning"), isNotNull(deal.returnDeliveredAt)));
  return eachDeal(due.map((r) => r.id), "Return refund", async (tx, id) => {
    const { d } = await lockDeal(tx, id, null);
    if (!returnRefundDue(d, now)) return false;
    if (d.chargeback === "open" || d.chargeback === "lost") return false; // staff decide (it's on their list)
    await refundReturn(
      tx,
      d,
      `The seller had ${RETURN_INSPECTION_DAYS} days to check the return and didn't report a problem with it.`,
    );
    return true;
  });
}

/** Pays every seller whose dispute window has passed. */
export async function releaseDuePayouts(now = new Date()) {
  const cutoff = new Date(now.getTime() - DISPUTE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const due = await db
    .select({ id: deal.id })
    .from(deal)
    .where(and(eq(deal.stage, "delivered"), lt(deal.deliveredAt, cutoff)));
  let released = 0;
  const failed: string[] = [];
  for (const { id } of due) {
    try {
      await db.transaction(async (tx) => {
        const { d, facts } = await lockDeal(tx, id, null);
        const sales = await sellerPaidSales(tx, d.sellerId);
        if (!autoReleaseDue(facts, sales, now)) return;
        if (d.chargeback === "open" || d.chargeback === "lost") return; // staff decide
        // Staff suspended the seller (often for scamming): never pay them automatically.
        // Staff end the deal (refund the buyer) or unsuspend the seller to let it pay.
        if (await sellerSuspended(tx, d.sellerId)) {
          const isNew = await raiseIssue(
            tx,
            `suspended-payout:${d.id}`,
            `A ${formatMoney(sellerPayout(d.priceCents))} payout is on hold because the seller is suspended. End the deal from its staff page, or unsuspend the seller to let it pay out.`,
            { dealId: d.id },
          );
          if (isNew) {
            await emailAdmins(
              tx,
              "A payout to a suspended seller is on hold",
              `A ${formatMoney(d.priceCents)} deal is due to pay its seller, but the seller is suspended, so Yabe didn't pay. ` +
                "Decide on the deal's staff page: end it (refund the buyer) or unsuspend the seller to pay them.",
              { href: `/admin/deals/${d.id}`, label: "See the deal" },
            );
          }
          return;
        }
        const why = d.receiptConfirmedAt
          ? `The buyer confirmed it's as described, and the ${NEW_SELLER_PAYOUT_DAYS}-day wait for new sellers is over.`
          : isNewSeller(sales)
            ? `${NEW_SELLER_PAYOUT_DAYS} days passed since delivery with no problem reported.`
            : `${DISPUTE_WINDOW_DAYS} days passed with no problem reported.`;
        await releaseToSeller(tx, id, why);
        released++;
      });
    } catch (e) {
      // One bad deal must not block everyone else's payout. It is retried on the next run.
      console.error(`Payout for deal ${id} failed`, e);
      failed.push(id);
      await notePayoutFailure(id, e).catch((err) => console.error("Couldn't record the payout failure", err));
    }
  }
  return { released, failed };
}

/** Counts a failed payout, and emails staff when it keeps failing. */
async function notePayoutFailure(dealId: string, error: unknown) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(deal)
      .set({ payoutFailures: sql`${deal.payoutFailures} + 1` })
      .where(eq(deal.id, dealId))
      .returning({ failures: deal.payoutFailures, priceCents: deal.priceCents });
    if (row?.failures === PAYOUT_FAILURES_BEFORE_ALERT) {
      await emailAdmins(
        tx,
        "A seller payout keeps failing",
        `Yabe has tried ${row.failures} times to pay the seller on a ${formatMoney(row.priceCents)} deal. ` +
          `Last error: ${error instanceof Error ? error.message : String(error)}. ` +
          "Often the seller's Stripe account needs more information. It keeps retrying daily.",
        { href: `/admin/deals/${dealId}`, label: "See the deal" },
      );
    }
  });
}

/** Everything the daily job does, in order. */
export async function runDailyJobs(now = new Date()) {
  const unpaid = await cancelUnpaidDeals(now);
  const unshipped = await refundUnshippedDeals(now);
  const pickups = await escalateUnconfirmedPickups(now);
  const tracking = await recheckShipments(now);
  const unscanned = await handleUnscannedLabels(now);
  const returns = await refundInspectedReturns(now);
  const payouts = await releaseDuePayouts(now);
  const fees = await collectStaleSellerCharges(now);
  return {
    cancelledUnpaid: unpaid.done.length,
    refundedUnshipped: unshipped.done.length,
    pickupsToStaff: pickups.done.length,
    deliveredOnRecheck: tracking.delivered.done.length,
    flaggedLost: tracking.flagged.done.length,
    remindedNoScan: unscanned.reminded.done.length,
    cancelledNoScan: unscanned.cancelled.done.length,
    refundedReturns: returns.done.length,
    released: payouts.released,
    feesTakenBack: fees.done.length,
    failed: [
      ...unpaid.failed,
      ...unshipped.failed,
      ...pickups.failed,
      ...tracking.delivered.failed,
      ...tracking.flagged.failed,
      ...unscanned.reminded.failed,
      ...unscanned.cancelled.failed,
      ...returns.failed,
      ...payouts.failed,
      ...fees.failed,
    ],
  };
}

/** Test mode only: pretend the seller's time to check a return has passed, then refund it. */
export async function skipReturnInspection(dealId: string) {
  const past = new Date(Date.now() - (RETURN_INSPECTION_DAYS * 24 + 1) * 60 * 60 * 1000);
  await db
    .update(deal)
    .set({ returnDeliveredAt: past })
    .where(and(eq(deal.id, dealId), eq(deal.stage, "returning"), isNotNull(deal.returnDeliveredAt)));
  return refundInspectedReturns();
}

/** Test mode only: pretend the dispute window has passed for one deal, then release it. */
export async function skipDisputeWindow(dealId: string) {
  // Past the new-seller wait too, so test deals pay out whoever the seller is.
  const days = Math.max(DISPUTE_WINDOW_DAYS, NEW_SELLER_PAYOUT_DAYS);
  const past = new Date(Date.now() - (days * 24 + 1) * 60 * 60 * 1000);
  await db
    .update(deal)
    .set({ deliveredAt: past })
    .where(and(eq(deal.id, dealId), eq(deal.stage, "delivered")));
  return releaseDuePayouts();
}
