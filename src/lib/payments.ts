import "server-only";
import { and, eq, lt } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { deal, dispute, listing, payment, shipment, user, type Address } from "@/db/schema";
import {
  autoReleaseDue,
  canResolveDispute,
  canCancelUnshipped,
  canHandOver,
  canConfirmPickup,
  canMarkDelivered,
  canMarkShipped,
  canPay,
  canReleaseByBuyer,
  canReportProblem,
  disputeDeadline,
  shipDeadline,
} from "./deal-rules";
import { check, DealError, lockDeal, nameOf, note, type Tx } from "./deals";
import { emailAdmins, emailDealParty } from "./email";
import { buyerProtectionFee, buyerTotal, formatMoney, sellerPayout } from "./money";
import { DISPUTE_WINDOW_DAYS, isHighValue, isPickupOnly, SELLER_FEE_RATE, SHIP_WITHIN_BUSINESS_DAYS } from "./rules";
import { PARCELS } from "./shipping-quote";
import { buyLabel, LabelError, labelUrl, shippoConfigured, trackingStatus } from "./shippo";
import { getStripe } from "./stripe";

// How money moves (Stripe Connect, "separate charges and transfers"):
// 1. Both sides confirm, then the buyer pays on a Stripe Checkout page.
//    The charge lands in Yabe's Stripe balance: that's the hold.
// 2. When the buyer OKs the item, or 3 days after delivery with no problem
//    reported, Yabe transfers the price minus the 8% fee to the seller's
//    Express account. Stripe pays it out to their bank.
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

/** Opens a Stripe Checkout page for the buyer. Returns its URL. */
export async function startCheckout(dealId: string, buyerId: string, origin: string) {
  return db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canPay(facts, role));
    const [l] = await tx.select({ title: listing.title }).from(listing).where(eq(listing.id, d.listingId));
    const protection = buyerProtectionFee(d.priceCents);
    const total = buyerTotal(d.priceCents, d.shippingCents);
    const line = (name: string, cents: number) => ({
      quantity: 1,
      price_data: { currency: "usd", unit_amount: cents, product_data: { name } },
    });
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      // Cards only: they settle right away, so Yabe can hold and release the money reliably.
      allowed_payment_method_types: ["card"],
      line_items: [
        line(l.title, d.priceCents),
        ...(d.shippingCents > 0 ? [line("Shipping", d.shippingCents)] : []),
        line("Yabe buyer protection (3%)", protection),
      ],
      payment_intent_data: { transfer_group: d.id, metadata: { deal_id: d.id } },
      ...(d.shippingCents > 0 ? { shipping_address_collection: { allowed_countries: ["US" as const] } } : {}),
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
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["payment_intent"] });
  if (session.payment_status !== "paid") return;
  const pi = session.payment_intent as Stripe.PaymentIntent | null;
  if (!pi) return;
  const chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);

  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(payment).where(eq(payment.checkoutSessionId, sessionId)).for("update");
    if (!p || p.status !== "pending") return; // unknown, or already handled
    const { d, facts } = await lockDeal(tx, p.dealId, null);
    const now = new Date();

    // Stripe must have charged exactly what Yabe asked for, in dollars. Anything
    // else (a deal already paid in another tab, or a mismatch) is given back.
    const wrongAmount = session.amount_total !== p.totalCents || session.currency !== "usd";
    if (wrongAmount) console.error(`Checkout ${sessionId} charged ${session.amount_total} ${session.currency}, expected ${p.totalCents} usd`);
    if (d.stage !== "confirmed" || wrongAmount) {
      const refund = await stripe.refunds.create({ payment_intent: pi.id }, { idempotencyKey: `dup-${p.id}` });
      await tx
        .update(payment)
        .set({ status: "refunded", paymentIntentId: pi.id, chargeId, refundId: refund.id, updatedAt: now })
        .where(eq(payment.id, p.id));
      return;
    }

    await tx
      .update(payment)
      .set({ status: "succeeded", paymentIntentId: pi.id, chargeId, updatedAt: now })
      .where(eq(payment.id, p.id));
    const ship = session.collected_information?.shipping_details;
    const shipTo: Address | null =
      ship?.address?.line1 && ship.address.city && ship.address.state && ship.address.postal_code
        ? {
            name: ship.name,
            street1: ship.address.line1,
            ...(ship.address.line2 ? { street2: ship.address.line2 } : {}),
            city: ship.address.city,
            state: ship.address.state,
            zip: ship.address.postal_code,
          }
        : null;
    await tx.update(deal).set({ stage: "paid", paidAt: now, shipTo, updatedAt: now }).where(eq(deal.id, d.id));
    const buyer = await nameOf(tx, d.buyerId);
    await note(
      tx,
      d.id,
      `${buyer} paid ${formatMoney(p.totalCents)}. Yabe holds the money until delivery. ` +
        `The seller has ${SHIP_WITHIN_BUSINESS_DAYS} business days to ship or hand it over.`,
    );
    const by = shipDeadline(now).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
    const pickup = isPickupOnly(facts.category);
    await emailDealParty(
      tx,
      d.id,
      "seller",
      `${buyer} paid: ${pickup ? "hand it over" : "ship it"} by ${by}`,
      `${buyer} paid and Yabe is holding the money. ` +
        (pickup
          ? `Meet up and hand the item over by ${by}.`
          : `Ship by ${by}. Open the deal to get your prepaid label.`) +
        `\n\nYou're paid ${formatMoney(sellerPayout(d.priceCents))} when ${buyer} confirms it's as described, or ${DISPUTE_WINDOW_DAYS} days after delivery.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "Payment received",
      `You paid ${formatMoney(p.totalCents)}. Yabe holds the money until you have the item. The seller has until ${by} to ${pickup ? "hand it over" : "ship"}.`,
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
 * buyer paid). Saves the seller's return address for next time.
 */
export async function buyYabeLabel(dealId: string, sellerId: string, from: Address) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canMarkShipped(facts, role));
    if (!d.shipTo) throw new DealError("The buyer's address is missing. Contact Yabe support.");
    const parcel = PARCELS[facts.category as keyof typeof PARCELS] ?? PARCELS.Electronics;
    const signature = isHighValue(d.priceCents);
    let label;
    try {
      const [me] = await tx.select({ email: user.email }).from(user).where(eq(user.id, sellerId));
      label = await buyLabel({ from: { ...from, email: me.email }, to: d.shipTo, parcel, signature, dealId: d.id });
    } catch (e) {
      if (e instanceof LabelError) throw new DealError(`Couldn't buy the label: ${e.message}`);
      throw e;
    }
    const now = new Date();
    await tx.update(user).set({ shipFrom: from, updatedAt: now }).where(eq(user.id, sellerId));
    await tx.insert(shipment).values({
      dealId: d.id,
      shippoTransactionId: label.transactionId,
      carrier: label.carrier,
      service: label.service,
      trackingNumber: label.trackingNumber,
      trackingUrl: label.trackingUrl,
      labelCostCents: label.costCents,
      signatureRequired: signature,
    });
    await tx
      .update(deal)
      .set({ stage: "shipped", shippedAt: now, carrier: label.carrier, trackingNumber: label.trackingNumber, updatedAt: now })
      .where(eq(deal.id, d.id));
    await note(
      tx,
      d.id,
      `${await nameOf(tx, sellerId)} printed a Yabe label: ${label.carrier} ${label.service}, tracking ${label.trackingNumber}` +
        (signature ? ". A signature is required on delivery." : "."),
    );
    await emailDealParty(
      tx,
      d.id,
      "buyer",
      "Your item is shipping",
      `${await nameOf(tx, sellerId)} printed the shipping label. It goes ${label.carrier}, tracking ${label.trackingNumber}.` +
        (signature ? " Someone needs to sign for it on delivery." : ""),
      "Track it",
    );
  });
}

/** The seller's label, if Yabe bought it. Returns a fresh download link. */
export async function labelLinkForSeller(dealId: string, sellerId: string) {
  const [row] = await db
    .select({ tx: shipment.shippoTransactionId })
    .from(shipment)
    .innerJoin(deal, eq(deal.id, shipment.dealId))
    .where(and(eq(shipment.dealId, dealId), eq(deal.sellerId, sellerId)));
  return row?.tx ? labelUrl(row.tx) : null;
}

/**
 * Shippo says tracking changed. The webhook body isn't signed, so re-read the
 * status from Shippo before acting on it.
 */
export async function onTrackingUpdate(trackingNumber: string) {
  const [s] = await db.select().from(shipment).where(eq(shipment.trackingNumber, trackingNumber));
  // Only Yabe's own labels count: their address is the buyer's, so "delivered" means delivered to them.
  if (!s?.shippoTransactionId) return;
  const status = await trackingStatus(s.carrier, s.trackingNumber);
  await db.update(shipment).set({ trackingStatus: status, updatedAt: new Date() }).where(eq(shipment.id, s.id));
  if (status === "DELIVERED") {
    await markDelivered(s.dealId).catch((e) => {
      if (!(e instanceof DealError)) throw e; // already delivered or disputed: nothing to do
    });
  }
}

export async function markHandedOver(dealId: string, sellerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, sellerId);
    check(canHandOver(facts, role));
    const now = new Date();
    await tx.update(deal).set({ stage: "shipped", shippedAt: now, updatedAt: now }).where(eq(deal.id, d.id));
    await note(
      tx,
      d.id,
      `${await nameOf(tx, sellerId)} says they handed it over in person. ${await nameOf(tx, d.buyerId)}, confirm you picked it up ` +
        "(or report a problem if you didn't get it).",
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

async function setDelivered(tx: Tx, dealId: string, why: string) {
  const now = new Date();
  await tx.update(deal).set({ stage: "delivered", deliveredAt: now, updatedAt: now }).where(eq(deal.id, dealId));
  const until = disputeDeadline(now).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  await note(
    tx,
    dealId,
    `${why} The buyer has ${DISPUTE_WINDOW_DAYS} days to report a problem, until ${until}. After that the seller is paid automatically.`,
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
    `${why} You're paid when the buyer confirms it's as described, or automatically after ${until} if they don't report a problem.`,
  );
}

// ---------------------------------------------------------------------------
// Paying the seller, problems and refunds
// ---------------------------------------------------------------------------

async function releaseToSeller(tx: Tx, dealId: string, why: string) {
  const [d] = await tx.select().from(deal).where(eq(deal.id, dealId));
  const [p] = await tx
    .select()
    .from(payment)
    .where(and(eq(payment.dealId, dealId), eq(payment.status, "succeeded")))
    .for("update");
  if (!p) throw new Error(`Deal ${dealId} has no successful payment to release.`);
  if (p.transferId) return; // already paid out
  const [seller] = await tx.select().from(user).where(eq(user.id, d.sellerId));
  if (!seller.stripeAccountId) throw new DealError("The seller hasn't set up payouts yet.");

  const amount = sellerPayout(d.priceCents);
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
  const now = new Date();
  await tx
    .update(payment)
    .set({ transferId: transfer.id, payoutCents: amount, updatedAt: now })
    .where(eq(payment.id, p.id));
  await tx.update(deal).set({ stage: "completed", completedAt: now, updatedAt: now }).where(eq(deal.id, d.id));
  await tx.update(listing).set({ status: "sold", updatedAt: now }).where(eq(listing.id, d.listingId));
  await note(tx, d.id, `${why} ${formatMoney(amount)} was sent to ${seller.name}.`);
  await emailDealParty(
    tx,
    d.id,
    "seller",
    `You've been paid ${formatMoney(amount)}`,
    `${why} Yabe sent ${formatMoney(amount)} (the ${formatMoney(d.priceCents)} price minus the ${Math.round(SELLER_FEE_RATE * 100)}% fee) to your payout account. Stripe usually moves it to your bank within a few business days.`,
  );
}

/** The buyer says it's as described: pay the seller now. */
export async function confirmReceipt(dealId: string, buyerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canReleaseByBuyer(facts, role));
    await releaseToSeller(tx, d.id, `${await nameOf(tx, buyerId)} confirmed it's as described.`);
  });
}

export async function reportProblem(dealId: string, buyerId: string, reason: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canReportProblem(facts, role));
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
      { href: `/admin/disputes/${d.id}`, label: "Review it" },
    );
  });
}

/** The seller didn't ship in time: the buyer cancels and gets a full refund. */
export async function cancelUnshipped(dealId: string, buyerId: string) {
  await db.transaction(async (tx) => {
    const { d, facts, role } = await lockDeal(tx, dealId, buyerId);
    check(canCancelUnshipped(facts, role));
    const [p] = await tx
      .select()
      .from(payment)
      .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")))
      .for("update");
    if (!p?.paymentIntentId) throw new Error(`Deal ${d.id} has no payment to refund.`);
    const refund = await getStripe().refunds.create(
      { payment_intent: p.paymentIntentId },
      { idempotencyKey: `refund-${p.id}` },
    );
    const now = new Date();
    await tx.update(payment).set({ status: "refunded", refundId: refund.id, updatedAt: now }).where(eq(payment.id, p.id));
    await tx
      .update(deal)
      .set({ stage: "cancelled", cancelledById: buyerId, cancelledAt: now, updatedAt: now })
      .where(eq(deal.id, d.id));
    await tx.update(listing).set({ status: "open", updatedAt: now }).where(eq(listing.id, d.listingId));
    await note(
      tx,
      d.id,
      `The seller didn't ship in time, so ${await nameOf(tx, buyerId)} cancelled. ${formatMoney(p.totalCents)} was refunded and the listing is open again.`,
    );
    await emailDealParty(
      tx,
      d.id,
      "seller",
      "The buyer cancelled",
      `The ${SHIP_WITHIN_BUSINESS_DAYS}-business-day shipping deadline passed, so ${await nameOf(tx, buyerId)} cancelled and got a full refund. Don't ship the item.`,
    );
  });
}

export type DisputeDecision = "seller" | "buyer";

/**
 * Yabe staff settle a reported problem. "seller": the seller is paid as usual.
 * "buyer": everything the buyer paid (item, shipping and protection fee) is
 * refunded. `explanation` is posted in the deal chat and emailed to both sides.
 */
export async function resolveDispute(dealId: string, staffId: string, decision: DisputeDecision, explanation: string) {
  await db.transaction(async (tx) => {
    const { d, facts } = await lockDeal(tx, dealId, null);
    check(canResolveDispute(facts));
    const [open] = await tx
      .select()
      .from(dispute)
      .where(and(eq(dispute.dealId, d.id), eq(dispute.status, "open")))
      .for("update");
    const now = new Date();
    const buyer = await nameOf(tx, d.buyerId);

    if (decision === "seller") {
      await releaseToSeller(tx, d.id, `Yabe reviewed the problem and decided for the seller: ${explanation}`);
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        "Yabe reviewed your problem report",
        `Yabe reviewed the chat, photos and tracking and decided the seller should be paid.\n\n${explanation}`,
      );
    } else {
      const [p] = await tx
        .select()
        .from(payment)
        .where(and(eq(payment.dealId, d.id), eq(payment.status, "succeeded")))
        .for("update");
      if (!p?.paymentIntentId) throw new Error(`Deal ${d.id} has no payment to refund.`);
      if (p.transferId) throw new DealError("The seller was already paid, so this can't be refunded here.");
      const refund = await getStripe().refunds.create(
        { payment_intent: p.paymentIntentId, metadata: { deal_id: d.id, reason: "dispute" } },
        { idempotencyKey: `dispute-refund-${p.id}` },
      );
      await tx.update(payment).set({ status: "refunded", refundId: refund.id, updatedAt: now }).where(eq(payment.id, p.id));
      await tx.update(deal).set({ stage: "refunded", updatedAt: now }).where(eq(deal.id, d.id));
      // The buyer can post a new listing if they still want one.
      await tx.update(listing).set({ status: "closed", updatedAt: now }).where(eq(listing.id, d.listingId));
      await note(
        tx,
        d.id,
        `Yabe reviewed the problem and refunded ${buyer} ${formatMoney(p.totalCents)}: ${explanation}`,
      );
      await emailDealParty(
        tx,
        d.id,
        "buyer",
        `You've been refunded ${formatMoney(p.totalCents)}`,
        `Yabe reviewed your problem report and refunded everything you paid, ${formatMoney(p.totalCents)}. ` +
          `It usually shows on your card within 5 to 10 business days.\n\n${explanation}`,
      );
      await emailDealParty(
        tx,
        d.id,
        "seller",
        "Yabe refunded the buyer",
        `Yabe reviewed ${buyer}'s problem report and refunded them, so this sale won't be paid out.\n\n${explanation}`,
      );
    }

    if (open) {
      await tx
        .update(dispute)
        .set({ status: "resolved", decision, outcome: explanation, resolvedById: staffId, resolvedAt: now })
        .where(eq(dispute.id, open.id));
    }
  });
}

/** Pays every seller whose dispute window has passed. Run by the scheduled job. */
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
        const { facts } = await lockDeal(tx, id, null);
        if (!autoReleaseDue(facts, now)) return;
        await releaseToSeller(tx, id, `${DISPUTE_WINDOW_DAYS} days passed with no problem reported.`);
        released++;
      });
    } catch (e) {
      // One bad deal must not block everyone else's payout. It is retried on the next run.
      console.error(`Payout for deal ${id} failed`, e);
      failed.push(id);
    }
  }
  return { released, failed };
}

/** Test mode only: pretend the dispute window has passed for one deal, then release it. */
export async function skipDisputeWindow(dealId: string) {
  const past = new Date(Date.now() - (DISPUTE_WINDOW_DAYS * 24 + 1) * 60 * 60 * 1000);
  await db
    .update(deal)
    .set({ deliveredAt: past })
    .where(and(eq(deal.id, dealId), eq(deal.stage, "delivered")));
  return releaseDuePayouts();
}
