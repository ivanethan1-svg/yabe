import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { deal, dispute, emailOutbox, listing, payment, sellerCharge, sellerChargeCollection, user } from "@/db/schema";

// A stand-in for Stripe that records what Yabe asks it to do.
const calls: { method: string; args: unknown[] }[] = [];
let sessionCount = 0;
// What each fake checkout session charges, so retrieve() can report it like Stripe.
const sessionTotals = new Map<string, number>();
let overrideAmount: number | null = null;
// Stripe Tax: whether it's set up, and the rate the fake charges (0 = buyer outside Texas).
let taxStatus = "active";
let taxRate = 0;
const record = (method: string, result: (...a: unknown[]) => unknown) =>
  vi.fn(async (...args: unknown[]) => {
    calls.push({ method, args });
    return result(...args);
  });
const fakeStripe = {
  v2: {
    core: {
      accounts: {
        create: record("accounts.create", () => ({ id: "acct_new" })),
        retrieve: record("accounts.retrieve", () => ({
          id: "acct_new",
          configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } } } },
        })),
      },
      accountLinks: { create: record("accountLinks.create", () => ({ url: "https://connect.stripe.test/onboard" })) },
    },
  },
  checkout: {
    sessions: {
      create: record("sessions.create", (params) => {
        const id = `cs_${++sessionCount}`;
        const items = (params as { line_items: { price_data: { unit_amount: number } }[] }).line_items;
        sessionTotals.set(id, items.reduce((sum, li) => sum + li.price_data.unit_amount, 0));
        return { id, url: `https://checkout.stripe.test/${sessionCount}` };
      }),
      retrieve: record("sessions.retrieve", (id) => {
        const subtotal = sessionTotals.get(id as string)!;
        const tax = Math.round(subtotal * taxRate);
        const address = taxRate
          ? { line1: "100 Congress Ave", city: "Austin", state: "TX", postal_code: "78701", country: "US" }
          : { line1: "1 W Elm St", city: "Chicago", state: "IL", postal_code: "60610", country: "US" };
        return {
        id,
        payment_status: "paid",
        amount_subtotal: subtotal,
        amount_total: overrideAmount ?? subtotal + tax,
        total_details: { amount_tax: tax },
        currency: "usd",
        collected_information: { shipping_details: { name: "Maya Lopez", address } },
        customer_details: { phone: "+1 (312) 555-0199", address },
        payment_intent: { id: `pi_for_${id}`, latest_charge: { id: `ch_for_${id}`, balance_transaction: { fee: 3_65 } } },
        };
      }),
      expire: record("sessions.expire", (id) => ({ id, status: "expired" })),
    },
  },
  tax: { settings: { retrieve: record("tax.settings.retrieve", () => ({ status: taxStatus })) } },
  refunds: { create: record("refunds.create", () => ({ id: "re_1" })) },
  transfers: { create: record("transfers.create", () => ({ id: "tr_1" })) },
};
vi.mock("@/lib/stripe", () => ({ getStripe: () => fakeStripe, stripeConfigured: () => true }));

// A stand-in for Shippo.
const cheapestRate = vi.fn<(opts: unknown) => Promise<number>>(async () => 13_96);
let carrierStatus = "TRANSIT";
let shippoOn = false;
const buyLabel = vi.fn<(opts: unknown) => Promise<object>>(async () => ({
  transactionId: "shippo_tx_1",
  carrier: "USPS",
  service: "Ground Advantage",
  trackingNumber: "9400100000000000000001",
  trackingUrl: "https://tools.usps.com/track",
  labelUrl: "https://shippo.test/label.pdf",
  costCents: 8_40,
}));
vi.mock("@/lib/shippo", () => ({
  shippoConfigured: () => shippoOn,
  buyLabel: (o: unknown) => buyLabel(o),
  labelUrl: async () => "https://shippo.test/label.pdf",
  trackingStatus: async () => carrierStatus,
  cheapestRateCents: (o: unknown) => cheapestRate(o),
  LabelError: class extends Error {},
}));

const { acceptListing, confirmDeal, getDealForUser, getMessages } = await import("@/lib/deals");
const { createListing } = await import("@/lib/listings");
const payments = await import("@/lib/payments");

const base = {
  title: "Nike Dunk Low Panda",
  category: "Sneakers" as const,
  price: 100,
  condition: "Used, good" as const,
  size: "US 9",
  details: null,
  shipToZip: "60614",
};

async function confirmedDeal(category: "Sneakers" | "Furniture" = "Sneakers") {
  const l = await createListing("maya", { ...base, category });
  const dealId = await acceptListing(l, "jordan", "60614");
  await confirmDeal(dealId, "maya");
  await confirmDeal(dealId, "jordan");
  return { dealId, listingId: l };
}

async function paidDeal(category: "Sneakers" | "Furniture" = "Sneakers") {
  const ids = await confirmedDeal(category);
  await payments.startCheckout(ids.dealId, "maya", "https://yabe.test");
  const [p] = await db.select().from(payment).where(eq(payment.dealId, ids.dealId));
  await payments.onCheckoutCompleted(p.checkoutSessionId);
  return { ...ids, sessionId: p.checkoutSessionId };
}

const stage = async (id: string) => (await getDealForUser(id, "maya"))!.stage;
const called = (m: string) => calls.filter((c) => c.method === m);

beforeEach(async () => {
  calls.length = 0;
  await db.execute(
    sql`truncate table "email_outbox", "rate_limit", "dispute", "payment", "message", "deal", "listing", "user" cascade`,
  );
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    { id: "jordan", name: "Jordan", email: "jordan@example.com", stripeAccountId: "acct_jordan", payoutsEnabled: true },
    { id: "staff", name: "Sam", email: "staff@yabe.test" },
  ]);
});

describe("seller payouts setup", () => {
  it("creates an Express account once and returns Stripe's onboarding link", async () => {
    expect(await payments.payoutSetupLink("maya", "https://yabe.test")).toBe("https://connect.stripe.test/onboard");
    expect(called("accounts.create")[0].args[0]).toMatchObject({
      dashboard: "express",
      defaults: { profile: { business_url: "https://yabe.test/sellers/maya" } },
      configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
    });
    await payments.payoutSetupLink("maya", "https://yabe.test");
    expect(called("accounts.create")).toHaveLength(1);
    expect(await payments.refreshPayoutStatus("maya")).toBe(true);
  });

  it("signs the seller up without a website if Stripe refuses it", async () => {
    fakeStripe.v2.core.accounts.create.mockImplementationOnce(async (...args: unknown[]) => {
      calls.push({ method: "accounts.create", args });
      throw Object.assign(new Error("Invalid URL."), { code: "url_invalid" });
    });
    expect(await payments.payoutSetupLink("maya", "https://yabe.test")).toBe("https://connect.stripe.test/onboard");
    const sent = called("accounts.create").map((c) => (c.args[0] as { defaults: { profile: object } }).defaults.profile);
    expect(sent[0]).toHaveProperty("business_url", "https://yabe.test/sellers/maya");
    expect(sent[1]).toMatchObject({ business_url: undefined });
  });

  it("only sends a website to Stripe from a public https site", () => {
    expect(payments.sellerProfileDefaults("maya", "http://localhost:3000").business_url).toBeUndefined();
    expect(payments.sellerProfileDefaults("maya", "https://yabe.app").business_url).toBe("https://yabe.app/sellers/maya");
  });
});

describe("buyer pays", () => {
  it("charges price + 3% + 50c protection and holds it", async () => {
    const { dealId } = await confirmedDeal();
    const url = await payments.startCheckout(dealId, "maya", "https://yabe.test");
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test/);
    const params = called("sessions.create")[0].args[0] as { line_items: { price_data: { unit_amount: number } }[] };
    // Item, shipping quote (sneakers within the region), 3% protection.
    expect(params.line_items.map((li) => li.price_data.unit_amount)).toEqual([100_00, 12_00, 3_50]);

    await expect(payments.startCheckout(dealId, "jordan", "https://yabe.test")).rejects.toThrow(/Only the buyer/);

    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ totalCents: 115_50, status: "pending" });
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    await payments.onCheckoutCompleted(p.checkoutSessionId); // webhooks can repeat
    expect(await stage(dealId)).toBe("paid");
    const [after] = await db.select().from(payment).where(eq(payment.id, p.id));
    expect(after).toMatchObject({ status: "succeeded", chargeId: `ch_for_${p.checkoutSessionId}`, stripeFeeCents: 3_65 });
    expect(called("transfers.create")).toHaveLength(0); // held, not paid out
  });

  it("charges and pays out on an accepted counter-offer price", async () => {
    const l = await createListing("maya", base);
    const dealId = await acceptListing(l, "jordan", "60614");
    const { counterOffer, answerCounter } = await import("@/lib/deals");
    await counterOffer(dealId, "jordan", 90_00);
    await answerCounter(dealId, "maya", true);
    await confirmDeal(dealId, "maya");
    await confirmDeal(dealId, "jordan");
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    const params = called("sessions.create")[0].args[0] as { line_items: { price_data: { unit_amount: number } }[] };
    expect(params.line_items.map((li) => li.price_data.unit_amount)).toEqual([90_00, 12_00, 3_20]);
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.confirmReceipt(dealId, "maya");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 82_80 }); // $90 - 8%
  });

  it("refunds a payment whose amount doesn't match what Yabe asked for", async () => {
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    overrideAmount = 1_00;
    try {
      await payments.onCheckoutCompleted(p.checkoutSessionId);
    } finally {
      overrideAmount = null;
    }
    expect(called("refunds.create")).toHaveLength(1);
    expect(await stage(dealId)).toBe("confirmed");
  });

  it("refunds a second payment for an already-paid deal", async () => {
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    await payments.startCheckout(dealId, "maya", "https://yabe.test"); // second tab
    const ps = await db.select().from(payment).where(eq(payment.dealId, dealId));
    await payments.onCheckoutCompleted(ps[0].checkoutSessionId);
    await payments.onCheckoutCompleted(ps[1].checkoutSessionId);
    expect(called("refunds.create")).toHaveLength(1);
    const statuses = (await db.select().from(payment).where(eq(payment.dealId, dealId))).map((p) => p.status).sort();
    expect(statuses).toEqual(["refunded", "succeeded"]);
  });
});

describe("paying the seller", () => {
  it("buyer confirms receipt: transfers price minus 8% to the seller", async () => {
    const { dealId, listingId } = await paidDeal();
    await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow(/Nothing to release/);
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.confirmReceipt(dealId, "maya");

    const t = called("transfers.create")[0].args[0];
    expect(t).toMatchObject({ amount: 92_00, destination: "acct_jordan", transfer_group: dealId });
    expect(await stage(dealId)).toBe("completed");
    const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
    expect(l.status).toBe("sold");
    // For the books: what Yabe kept and what Stripe charged.
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ payoutCents: 92_00, sellerFeeCents: 8_00, stripeFeeCents: 3_65 });
    expect((await getMessages(dealId)).at(-1)?.body).toContain("$92 was sent to Jordan");
  });

  it("pays automatically 3 days after delivery, not before", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "UPS", "1Z999AA10123456784");
    await payments.markDelivered(dealId);
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 2 * 86_400_000))).toEqual({ released: 0, failed: [] });
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 4 * 86_400_000))).toEqual({ released: 1, failed: [] });
    expect(await stage(dealId)).toBe("completed");
    expect(called("transfers.create")).toHaveLength(1);
  });

  it("a reported problem freezes the money", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.");
    expect(await stage(dealId)).toBe("disputed");
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 10 * 86_400_000))).toEqual({ released: 0, failed: [] });
    await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow();
    expect(called("transfers.create")).toHaveLength(0);
  });

  it("furniture: seller hands it over in person instead of shipping", async () => {
    const { dealId } = await paidDeal("Furniture");
    await expect(payments.markShipped(dealId, "jordan", "USPS", "9400111899223")).rejects.toThrow(/pickup/);
    await expect(payments.confirmPickup(dealId, "maya")).rejects.toThrow(/hasn't marked/);
    await payments.markHandedOver(dealId, "jordan");
    // The seller alone can't start the payout clock: the buyer has to confirm.
    expect(await stage(dealId)).toBe("shipped");
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 10 * 86_400_000))).toEqual({ released: 0, failed: [] });
    await expect(payments.markDelivered(dealId)).rejects.toThrow(/buyer confirms/);
    await expect(payments.confirmPickup(dealId, "jordan")).rejects.toThrow(/Only the buyer/);
    await payments.confirmPickup(dealId, "maya");
    expect(await stage(dealId)).toBe("delivered");
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 4 * 86_400_000))).toEqual({ released: 1, failed: [] });
  });

  it("furniture: the buyer can report a problem instead of confirming the pickup", async () => {
    const { dealId } = await paidDeal("Furniture");
    await payments.markHandedOver(dealId, "jordan");
    await payments.reportProblem(dealId, "maya", "The seller never showed up for the pickup.");
    expect(await stage(dealId)).toBe("disputed");
  });
});

describe("shipping", () => {
  it("rejects furniture pickup that isn't local", async () => {
    const l = await createListing("maya", { ...base, category: "Furniture" });
    await expect(acceptListing(l, "jordan", "10001")).rejects.toThrow(/local pickup/);
  });

  it("buys a Yabe label to the address from checkout, then tracking marks it delivered", async () => {
    const { dealId } = await paidDeal();
    const from = { name: "Jordan", street1: "5 Main St", city: "Evanston", state: "IL", zip: "60201", phone: "3125550100" };
    await payments.buyYabeLabel(dealId, "jordan", from);
    const opts = buyLabel.mock.calls[0][0] as { from: { email: string; phone: string }; to: { zip: string }; signature: boolean };
    expect(opts.to.zip).toBe("60610");
    // USPS refuses labels without the sender's email and phone.
    expect(opts.from.phone).toBe("3125550100");
    expect(opts.from.email).toMatch(/@/);
    expect(opts.signature).toBe(false);
    const d = await getDealForUser(dealId, "jordan");
    expect(d).toMatchObject({ stage: "shipped", carrier: "USPS", trackingNumber: "9400100000000000000001" });
    const [j] = await db.select().from(user).where(eq(user.id, "jordan"));
    expect(j.shipFrom?.zip).toBe("60201");
    expect(await payments.labelLinkFor(dealId, "maya")).toBeNull(); // buyer can't fetch the label

    await payments.onTrackingUpdate("9400100000000000000001");
    expect(await stage(dealId)).toBe("shipped");
    carrierStatus = "DELIVERED";
    await payments.onTrackingUpdate("9400100000000000000001");
    await payments.onTrackingUpdate("9400100000000000000001"); // repeats are harmless
    expect(await stage(dealId)).toBe("delivered");
    carrierStatus = "TRANSIT";
  });
});

describe("fake deliveries", () => {
  it("with Shippo on, a seller can't type in any tracking number", async () => {
    const { dealId } = await paidDeal();
    shippoOn = true;
    try {
      await expect(payments.markShipped(dealId, "jordan", "USPS", "9400111899223")).rejects.toThrow(/prepaid label/);
    } finally {
      shippoOn = false;
    }
    expect(await stage(dealId)).toBe("paid");
  });

  it("refuses a tracking number already used on another deal", async () => {
    const first = await paidDeal();
    await payments.markShipped(first.dealId, "jordan", "USPS", "9400111899223");
    const second = await paidDeal();
    await expect(payments.markShipped(second.dealId, "jordan", "USPS", "9400111899223")).rejects.toThrow(/already used/);
  });

  it("tracking updates only count for Yabe's own labels", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    carrierStatus = "DELIVERED";
    try {
      await payments.onTrackingUpdate("9400111899223");
    } finally {
      carrierStatus = "TRANSIT";
    }
    expect(await stage(dealId)).toBe("shipped");
  });
});

describe("refunds", () => {
  it("buyer can cancel for a full refund only after the ship deadline", async () => {
    const { dealId, listingId } = await paidDeal();
    await expect(payments.cancelUnshipped(dealId, "maya")).rejects.toThrow(/still has time/);
    await db.update(deal).set({ paidAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(deal.id, dealId));
    await payments.cancelUnshipped(dealId, "maya");
    expect(called("refunds.create")).toHaveLength(1);
    expect(await stage(dealId)).toBe("cancelled");
    const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
    expect(l.status).toBe("open");
    const [c] = await db.select().from(sellerCharge);
    expect(c).toMatchObject({ sellerId: "jordan", dealId, amountCents: 5_00, collectedCents: 0 });
  });
});

describe("cancellation fees for sellers at fault", () => {
  async function unshippedRefund() {
    const ids = await paidDeal();
    await db.update(deal).set({ paidAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(deal.id, ids.dealId));
    await payments.cancelUnshipped(ids.dealId, "maya");
    return ids;
  }
  let tracking = 0;
  async function deliveredDeal() {
    const ids = await paidDeal();
    await payments.markShipped(ids.dealId, "jordan", "USPS", `94001118992${String(++tracking).padStart(2, "0")}`);
    await payments.markDelivered(ids.dealId);
    return ids;
  }

  it("comes out of the seller's next payout, and is recorded against both deals", async () => {
    const missed = await unshippedRefund();
    const next = await deliveredDeal();
    calls.length = 0;
    await payments.confirmReceipt(next.dealId, "maya");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00 - 5_00 });
    const [p] = await db.select().from(payment).where(eq(payment.dealId, next.dealId));
    expect(p.payoutCents).toBe(87_00);
    const [c] = await db.select().from(sellerCharge);
    expect(c).toMatchObject({ dealId: missed.dealId, collectedCents: 5_00 });
    expect(c.settledAt).not.toBeNull();
    const [col] = await db.select().from(sellerChargeCollection);
    expect(col).toMatchObject({ chargeId: c.id, payoutDealId: next.dealId, amountCents: 5_00 });
  });

  it("is only charged once per deal, and not again on later payouts", async () => {
    await unshippedRefund();
    const a = await deliveredDeal();
    await payments.confirmReceipt(a.dealId, "maya");
    const b = await deliveredDeal();
    calls.length = 0;
    await payments.confirmReceipt(b.dealId, "maya");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00 });
  });

  it("spreads over several payouts when one isn't enough, and sends nothing when it all goes to fees", async () => {
    await unshippedRefund();
    // Pretend the seller owes more than the next payout ($92).
    await db.update(sellerCharge).set({ amountCents: 100_00 });
    const a = await deliveredDeal();
    calls.length = 0;
    await payments.confirmReceipt(a.dealId, "maya");
    expect(called("transfers.create")).toHaveLength(0); // all $92 went to the fee
    expect(await stage(a.dealId)).toBe("completed");
    const [pa] = await db.select().from(payment).where(eq(payment.dealId, a.dealId));
    expect(pa).toMatchObject({ payoutCents: 0, transferId: null });
    const b = await deliveredDeal();
    await payments.confirmReceipt(b.dealId, "maya");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00 - 8_00 });
    const [c] = await db.select().from(sellerCharge);
    expect(c.collectedCents).toBe(100_00);
    expect(c.settledAt).not.toBeNull();
  });

  it("isn't collected once staff waive it", async () => {
    await unshippedRefund();
    const { waiveSellerCharge } = await import("@/lib/admin");
    const [c] = await db.select().from(sellerCharge);
    await expect(waiveSellerCharge("jordan", c.id)).rejects.toThrow(/Another staff member/);
    await waiveSellerCharge("staff", c.id);
    await expect(waiveSellerCharge("staff", c.id)).rejects.toThrow(/already/);
    const a = await deliveredDeal();
    calls.length = 0;
    await payments.confirmReceipt(a.dealId, "maya");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00 });
  });

  it("is charged when staff refund the buyer for a seller's fault, but not for a carrier loss", async () => {
    const a = await deliveredDeal();
    await payments.reportProblem(a.dealId, "maya", "The box was empty when it came.");
    await payments.resolveDispute(a.dealId, "staff", { kind: "buyer", sellerAtFault: true }, "Seller sent an empty box.");
    const b = await deliveredDeal();
    await payments.reportProblem(b.dealId, "maya", "Never got it, tracking is wrong.");
    await payments.resolveDispute(b.dealId, "staff", { kind: "buyer", sellerAtFault: false }, "Lost by the carrier.");
    const charges = await db.select().from(sellerCharge);
    expect(charges.map((c) => c.dealId)).toEqual([a.dealId]);
    const disputes = await db.select().from(dispute);
    expect(disputes.find((x) => x.dealId === a.dealId)?.sellerAtFault).toBe(true);
    expect(disputes.find((x) => x.dealId === b.dealId)?.sellerAtFault).toBe(false);
  });
});

describe("staff settle a reported problem", () => {
  async function disputedDeal() {
    const ids = await paidDeal();
    await payments.markShipped(ids.dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(ids.dealId);
    await payments.reportProblem(ids.dealId, "maya", "The left shoe has a big scuff.");
    calls.length = 0;
    return ids;
  }

  it("pays the seller when staff decide for them", async () => {
    const { dealId } = await disputedDeal();
    await payments.resolveDispute(dealId, "staff", { kind: "seller" }, "The scuff shows in the seller's photos before shipping.");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00, destination: "acct_jordan" });
    expect(await stage(dealId)).toBe("completed");
    const [x] = await db.select().from(dispute).where(eq(dispute.dealId, dealId));
    expect(x).toMatchObject({ status: "resolved", decision: "seller", resolvedById: "staff" });
    expect((await getMessages(dealId)).at(-1)?.body).toContain("decided for the seller");
    // Settled once only.
    await expect(payments.resolveDispute(dealId, "staff", { kind: "buyer", sellerAtFault: true }, "Changed my mind about it.")).rejects.toThrow(/no open problem/);
  });

  it("refunds everything the buyer paid when staff decide for them", async () => {
    const { dealId, listingId } = await disputedDeal();
    await payments.resolveDispute(dealId, "staff", { kind: "buyer", sellerAtFault: true }, "The seller's photos didn't show the scuff.");
    expect(called("refunds.create")[0].args[0]).toMatchObject({ payment_intent: expect.stringMatching(/^pi_for_/) });
    expect(called("transfers.create")).toHaveLength(0);
    expect(await stage(dealId)).toBe("refunded");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p.status).toBe("refunded");
    const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
    expect(l.status).toBe("closed");
    // The chat is closed and nothing more can happen to the money.
    await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow();
    expect(await payments.releaseDuePayouts(new Date(Date.now() + 10 * 86_400_000))).toEqual({ released: 0, failed: [] });
  });

  it("can't settle a deal with no reported problem", async () => {
    const { dealId } = await paidDeal();
    await expect(payments.resolveDispute(dealId, "staff", { kind: "buyer", sellerAtFault: true }, "No problem was reported here.")).rejects.toThrow(/no open problem/);
  });
});

describe("emails", () => {
  const subjects = async (to: string) =>
    (await db.select().from(emailOutbox).where(eq(emailOutbox.to, to))).map((e) => e.subject);

  it("tells each side about the key steps of a deal", async () => {
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      const { dealId } = await paidDeal();
      await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
      await payments.markDelivered(dealId);
      await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.");
      await payments.resolveDispute(dealId, "staff", { kind: "seller" }, "The scuff shows in the seller's photos.");
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
    expect(await subjects("maya@example.com")).toEqual([
      "Jordan accepted your offer · Nike Dunk Low Panda",
      "Deal confirmed: time to pay · Nike Dunk Low Panda",
      "Payment received · Nike Dunk Low Panda",
      "Your item shipped · Nike Dunk Low Panda",
      "Delivered: check your item · Nike Dunk Low Panda",
      "Yabe reviewed your problem report · Nike Dunk Low Panda",
    ]);
    expect(await subjects("jordan@example.com")).toEqual([
      "Maya confirmed the deal · Nike Dunk Low Panda",
      expect.stringMatching(/^Maya paid: ship it by /),
      "Delivered · Nike Dunk Low Panda",
      "Maya reported a problem · Nike Dunk Low Panda",
      "You've been paid $92 · Nike Dunk Low Panda",
    ]);
    expect(await subjects("staff@yabe.test")).toEqual(["New problem to review on Yabe"]);
  });

  it("sends nothing for a step that failed", async () => {
    const { dealId } = await confirmedDeal();
    const before = (await db.select().from(emailOutbox)).length;
    await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow();
    expect((await db.select().from(emailOutbox)).length).toBe(before);
  });

  it("emails about new chat messages at most once every 30 minutes", async () => {
    const { sendMessage } = await import("@/lib/deals");
    const l = await createListing("maya", base);
    const dealId = await acceptListing(l, "jordan", "60614");
    await sendMessage(dealId, "jordan", { body: "Here you go" });
    await sendMessage(dealId, "jordan", { body: "And another" });
    await sendMessage(dealId, "maya", { body: "Thanks!" });
    expect((await subjects("maya@example.com")).filter((s) => s.startsWith("New message"))).toHaveLength(1);
    expect((await subjects("jordan@example.com")).filter((s) => s.startsWith("New message"))).toHaveLength(1);
  });

  it("sends queued emails once, and retries failures", async () => {
    const email = await import("@/lib/email");
    await confirmedDeal();
    const queued = (await db.select().from(emailOutbox)).length;
    expect(queued).toBeGreaterThan(0);
    email.unsentLog.length = 0;
    expect(await email.flushEmails()).toEqual({ sent: queued });
    expect(email.unsentLog).toHaveLength(queued);
    expect(email.unsentLog[0].link?.href).toMatch(/^\/deals\//);
    expect(await email.flushEmails()).toEqual({ sent: 0 });

    // A provider error is recorded and the email stays queued.
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM = "Yabe <hi@yabe.test>";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 500 }));
    try {
      await email.queueEmail(db, { to: "x@example.com", subject: "Hi", body: "Hello" });
      expect(await email.flushEmails()).toEqual({ sent: 0 });
      const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.to, "x@example.com"));
      expect(row).toMatchObject({ attempts: 1, sentAt: null });
      expect(row.lastError).toContain("500");
      fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
      expect(await email.flushEmails()).toEqual({ sent: 1 });
      const body = JSON.parse(String(fetchMock.mock.calls.at(-1)![1]!.body));
      expect(body).toMatchObject({ from: "Yabe <hi@yabe.test>", to: ["x@example.com"], subject: "Hi" });
    } finally {
      fetchMock.mockRestore();
      delete process.env.RESEND_API_KEY;
      delete process.env.EMAIL_FROM;
    }
  });

  it("escapes what people type before putting it in an email", async () => {
    const { renderEmail } = await import("@/lib/email");
    const { html } = renderEmail({ to: "a@b.c", subject: "s", body: 'Maya wrote: "<script>x</script>"' });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

// ---------------------------------------------------------------------------
// Nothing stays stuck (the daily job), and staff tools
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const later = (days: number) => new Date(Date.now() + days * DAY);
const adminSubjects = async () =>
  (await db.select().from(emailOutbox).where(eq(emailOutbox.to, "staff@yabe.test"))).map((e) => e.subject);

describe("the daily job", () => {
  it("cancels a deal the buyer didn't pay within 48 hours, and closes their checkout page", async () => {
    const { dealId, listingId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    expect((await payments.cancelUnpaidDeals(later(1))).done).toHaveLength(0);
    expect((await payments.cancelUnpaidDeals(later(2.1))).done).toEqual([dealId]);
    expect(await stage(dealId)).toBe("cancelled");
    expect(called("sessions.expire")).toHaveLength(1);
    const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
    expect(l.status).toBe("open");
    // If the buyer somehow pays the old page anyway, it's refunded.
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    await db.update(payment).set({ status: "pending" }).where(eq(payment.id, p.id));
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    expect(called("refunds.create")).toHaveLength(1);
  });

  it("refunds the buyer when nothing ships within 5 business days", async () => {
    const { dealId, listingId } = await paidDeal();
    expect((await payments.refundUnshippedDeals(later(4))).done).toHaveLength(0); // at most 4 business days
    expect((await payments.refundUnshippedDeals(later(8))).done).toEqual([dealId]);
    expect(await stage(dealId)).toBe("cancelled");
    expect(called("refunds.create")[0].args[0]).toMatchObject({ payment_intent: expect.stringMatching(/^pi_for_/) });
    const [l] = await db.select().from(listing).where(eq(listing.id, listingId));
    expect(l.status).toBe("open");
  });

  it("counts a local pickup as picked up 3 days after the hand-over if the buyer does nothing", async () => {
    const { dealId } = await paidDeal("Furniture");
    await payments.markHandedOver(dealId, "jordan");
    expect((await payments.autoConfirmPickups(later(2))).done).toHaveLength(0);
    expect((await payments.autoConfirmPickups(later(3.1))).done).toEqual([dealId]);
    expect(await stage(dealId)).toBe("delivered");
    // The buyer still gets the full 3-day problem window from now.
    expect(await payments.releaseDuePayouts(later(3.1))).toEqual({ released: 0, failed: [] });
  });

  it("re-checks tracking in case Shippo's message was missed, and flags lost packages once", async () => {
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    shippoOn = true;
    try {
      const from = { name: "Jordan", street1: "5 Main St", city: "Evanston", state: "IL", zip: "60201", phone: "3125550100" };
      const first = await paidDeal();
      await payments.buyYabeLabel(first.dealId, "jordan", from);
      carrierStatus = "DELIVERED";
      expect((await payments.recheckShipments()).delivered.done).toEqual([first.dealId]);
      expect(await stage(first.dealId)).toBe("delivered");

      carrierStatus = "TRANSIT";
      buyLabel.mockResolvedValueOnce({
        transactionId: "shippo_tx_2", carrier: "USPS", service: "Ground Advantage",
        trackingNumber: "9400100000000000000002", trackingUrl: null, labelUrl: "x", costCents: 8_40,
      });
      const second = await paidDeal();
      await payments.buyYabeLabel(second.dealId, "jordan", from);
      expect((await payments.recheckShipments(later(10))).flagged.done).toHaveLength(0);
      expect((await payments.recheckShipments(later(15))).flagged.done).toEqual([second.dealId]);
      expect((await payments.recheckShipments(later(16))).flagged.done).toHaveLength(0); // once only
      expect(await adminSubjects()).toEqual(["A package may be lost"]);
    } finally {
      shippoOn = false;
      carrierStatus = "TRANSIT";
      delete process.env.ADMIN_EMAILS;
    }
  });

  it("emails staff when a payout fails twice, and keeps retrying", async () => {
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      const { dealId } = await paidDeal();
      await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
      await payments.markDelivered(dealId);
      fakeStripe.transfers.create.mockRejectedValueOnce(new Error("Account restricted")).mockRejectedValueOnce(new Error("Account restricted"));
      expect((await payments.releaseDuePayouts(later(4))).failed).toEqual([dealId]);
      expect(await adminSubjects()).toEqual([]);
      expect((await payments.releaseDuePayouts(later(5))).failed).toEqual([dealId]);
      expect(await adminSubjects()).toEqual(["A seller payout keeps failing"]);
      expect((await payments.releaseDuePayouts(later(6))).released).toBe(1);
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });

  it("runs everything in one go", async () => {
    const r = await payments.runDailyJobs();
    expect(r).toMatchObject({ cancelledUnpaid: 0, refundedUnshipped: 0, released: 0, failed: [] });
  });
});

describe("settling problems: partial refunds and returns", () => {
  const from = { name: "Jordan", street1: "5 Main St", city: "Evanston", state: "IL", zip: "60201", phone: "3125550100" };
  async function disputedWithLabel() {
    shippoOn = true;
    const ids = await paidDeal();
    await payments.buyYabeLabel(ids.dealId, "jordan", from);
    await payments.markDelivered(ids.dealId);
    await payments.reportProblem(ids.dealId, "maya", "The left shoe has a big scuff.");
    calls.length = 0;
    return ids;
  }

  it("a partial refund pays the seller on the lower price", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.");
    await expect(
      payments.resolveDispute(dealId, "staff", { kind: "partial", refundCents: 100_00 }, "Too much for a partial refund."),
    ).rejects.toThrow(/less than/);
    await payments.resolveDispute(dealId, "staff", { kind: "partial", refundCents: 20_00 }, "Small scuff: $20 back, keep them.");
    expect(called("refunds.create").at(-1)!.args[0]).toMatchObject({ amount: 20_00 });
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 73_60 }); // ($100 - $20) - 8%
    expect(await stage(dealId)).toBe("completed");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ status: "succeeded", refundedCents: 20_00, payoutCents: 73_60 });
    const [x] = await db.select().from(dispute).where(eq(dispute.dealId, dealId));
    expect(x).toMatchObject({ decision: "partial", refundCents: 20_00 });
  });

  it("a return sends the buyer a label and refunds them once it's back (buyer pays the label)", async () => {
    try {
      const { dealId } = await disputedWithLabel();
      buyLabel.mockResolvedValueOnce({
        transactionId: "shippo_tx_return", carrier: "USPS", service: "Ground Advantage",
        trackingNumber: "9400100000000000000099", trackingUrl: null, labelUrl: "x", costCents: 7_50,
      });
      await payments.resolveDispute(dealId, "staff", { kind: "return", returnPaidBy: "buyer" }, "Wrong size sent back at buyer's cost.");
      const opts = buyLabel.mock.calls.at(-1)![0] as { from: { zip: string; phone: string }; to: { zip: string } };
      expect(opts.from).toMatchObject({ zip: "60610", phone: "3125550199" }); // from the buyer
      expect(opts.to.zip).toBe("60201"); // back to the seller
      expect(await stage(dealId)).toBe("returning");
      expect(await payments.labelLinkFor(dealId, "maya")).toBe("https://shippo.test/label.pdf");
      expect(called("refunds.create")).toHaveLength(0); // not until it's back

      carrierStatus = "DELIVERED";
      await payments.onTrackingUpdate("9400100000000000000099");
      expect(await stage(dealId)).toBe("refunded");
      // Buyer at fault: Yabe keeps the $14.75 shipping and $3 protection; the label comes off the $100 price.
      expect(called("refunds.create")[0].args[0]).toMatchObject({ amount: 100_00 - 7_50 });
      expect(await db.select().from(sellerCharge)).toHaveLength(0); // the seller did nothing wrong
      expect(called("transfers.create")).toHaveLength(0);
    } finally {
      shippoOn = false;
      carrierStatus = "TRANSIT";
    }
  });

  it("a return the seller caused is refunded in full", async () => {
    try {
      const { dealId } = await disputedWithLabel();
      buyLabel.mockResolvedValueOnce({
        transactionId: "shippo_tx_return2", carrier: "USPS", service: "Ground Advantage",
        trackingNumber: "9400100000000000000098", trackingUrl: null, labelUrl: "x", costCents: 7_50,
      });
      await payments.resolveDispute(dealId, "staff", { kind: "return", returnPaidBy: "seller" }, "Not as described; seller at fault.");
      await payments.finishReturn(dealId);
      expect(called("refunds.create")[0].args[0]).toMatchObject({ amount: 118_25 }); // $100 + $14.75 + $3.50
      // Both labels and Stripe's card fee cost more than 5% ($5), so the seller owes those.
      const [c] = await db.select().from(sellerCharge);
      expect(c).toMatchObject({ sellerId: "jordan", dealId, amountCents: 8_40 + 7_50 + 3_65 });
      const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
      expect(p.stripeFeeCents).toBe(3_65);
    } finally {
      shippoOn = false;
    }
  });

  it("staff can't settle a problem on their own deal", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.");
    await expect(payments.resolveDispute(dealId, "jordan", { kind: "seller" }, "Paying myself, obviously.")).rejects.toThrow(/another staff member/);
  });
});

describe("staff end a deal", () => {
  it("cancels before payment and refunds after", async () => {
    const before = await confirmedDeal();
    await payments.staffCancelDeal(before.dealId, "staff", "Buyer asked us to cancel it.");
    expect(await stage(before.dealId)).toBe("cancelled");
    expect(called("refunds.create")).toHaveLength(0);

    const after = await paidDeal();
    await payments.markShipped(after.dealId, "jordan", "USPS", "9400111899223");
    await payments.staffCancelDeal(after.dealId, "staff", "The package was lost in transit.");
    expect(await stage(after.dealId)).toBe("refunded");
    expect(called("refunds.create")).toHaveLength(1);
    expect(await db.select().from(sellerCharge)).toHaveLength(0);
    const [l] = await db.select().from(listing).where(eq(listing.id, after.listingId));
    expect(l.status).toBe("closed");
    await expect(payments.staffCancelDeal(after.dealId, "staff", "Again, just to be sure.")).rejects.toThrow(/already finished/);
  });

  it("staff ending a paid deal on the buyer's side keeps Yabe's fees and the shipping", async () => {
    const { dealId } = await paidDeal();
    calls.length = 0;
    await payments.staffCancelDeal(dealId, "staff", "Buyer changed their mind after paying.", "buyer");
    expect(called("refunds.create")[0].args[0]).toMatchObject({ amount: 100_00 });
    expect(await stage(dealId)).toBe("refunded");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ refundedCents: 100_00, status: "succeeded" });
    expect(await db.select().from(sellerCharge)).toHaveLength(0);
  });

  it("staff ending a paid deal on the seller's side refunds everything and charges the seller", async () => {
    const { dealId } = await paidDeal();
    calls.length = 0;
    await payments.staffCancelDeal(dealId, "staff", "Seller sold it somewhere else.", "seller");
    expect(called("refunds.create")[0].args[0]).not.toHaveProperty("amount"); // the full payment
    const [c] = await db.select().from(sellerCharge);
    expect(c).toMatchObject({ dealId, amountCents: 5_00 });
  });
});

describe("card chargebacks", () => {
  it("holds the payout while the bank decides, and tells staff", async () => {
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      const { dealId, sessionId } = await paidDeal();
      await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
      await payments.markDelivered(dealId);
      const dispute = { charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}`, amount: 115_00, reason: "fraudulent", status: "needs_response" };
      await payments.onChargebackOpened(dispute as never);
      expect(await adminSubjects()).toEqual(["Chargeback on a Yabe deal"]);
      expect(await payments.releaseDuePayouts(later(4))).toEqual({ released: 0, failed: [] });
      await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow(/disputing/);
      await payments.onChargebackClosed({ ...dispute, status: "won" } as never);
      expect((await payments.releaseDuePayouts(later(4))).released).toBe(1);
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
  });
});

describe("suspending a member", () => {
  it("signs them out, blocks sign-in and takes their listings down", async () => {
    const admin = await import("@/lib/admin");
    const { session } = await import("@/db/schema");
    const l = await createListing("maya", base);
    await db.insert(session).values({ id: "s1", token: "t1", userId: "maya", expiresAt: later(7) });
    await admin.suspendMember("staff", "maya");
    expect(await admin.suspendedEmail("MAYA@example.com")).toBe(true);
    expect(await db.select().from(session).where(eq(session.userId, "maya"))).toHaveLength(0);
    const [row] = await db.select().from(listing).where(eq(listing.id, l));
    expect(row.status).toBe("closed");
    await expect(admin.suspendMember("staff", "staff")).rejects.toThrow(/yourself/);
    await admin.unsuspendMember("maya");
    expect(await admin.suspendedEmail("maya@example.com")).toBe(false);
  });
});

describe("shipping quotes", () => {
  it("are the live carrier rate plus 5%, with the table as a fallback", async () => {
    shippoOn = true;
    try {
      const l = await createListing("maya", base);
      const dealId = await acceptListing(l, "jordan", "94103");
      expect((await getDealForUser(dealId, "maya"))!.shippingCents).toBe(14_75); // $13.96 + 5% = $14.66, up to the quarter
      expect(cheapestRate.mock.calls.at(-1)![0]).toMatchObject({ fromZip: "94103", toZip: "60614", signature: false });

      cheapestRate.mockRejectedValueOnce(new Error("Shippo is down"));
      const other = await acceptListing(await createListing("maya", base), "jordan", "60614");
      expect((await getDealForUser(other, "maya"))!.shippingCents).toBe(12_00); // the table estimate

      await acceptListing(await createListing("maya", { ...base, price: 650 }), "jordan", "60614");
      expect(cheapestRate.mock.calls.at(-1)![0]).toMatchObject({ signature: true });
    } finally {
      shippoOn = false;
    }
  });
});

describe("sales tax (Stripe Tax)", () => {
  type Session = {
    automatic_tax?: { enabled: boolean };
    billing_address_collection?: string;
    line_items: { price_data: { tax_behavior?: string; product_data: { tax_code?: string } } }[];
  };
  const lastSession = () => called("sessions.create").at(-1)!.args[0] as Session;
  const payFor = async (dealId: string) => (await db.select().from(payment).where(eq(payment.dealId, dealId)))[0];

  async function texasPaidDeal(category: "Sneakers" | "Furniture" = "Sneakers") {
    taxRate = 0.0825;
    const ids = await paidDeal(category);
    calls.length = 0;
    return ids;
  }

  beforeEach(() => {
    taxStatus = "active";
    taxRate = 0;
  });

  it("asks Stripe to add tax, with a tax code on every line, and records it", async () => {
    const { dealId } = await texasPaidDeal();
    const p = await payFor(dealId);
    const preTax = p.itemCents + p.shippingCents + p.protectionCents;
    const tax = Math.round(preTax * 0.0825);
    expect(p).toMatchObject({ status: "succeeded", taxCents: tax, totalCents: preTax + tax, taxState: "TX", taxPostalCode: "78701" });
    expect(await stage(dealId)).toBe("paid");
    const [buyerEmail] = await db.select().from(emailOutbox).where(eq(emailOutbox.subject, "Payment received · Nike Dunk Low Panda"));
    expect(buyerEmail.body).toMatch(/including \$\d+\.\d\d sales tax/);
  });

  it("sends the right Checkout settings", async () => {
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    const s = lastSession();
    expect(s.automatic_tax).toEqual({ enabled: true });
    expect(s.line_items.map((li) => li.price_data.product_data.tax_code)).toEqual(["txcd_99999999", "txcd_92010001", "txcd_99999999"]);
    expect(s.line_items.every((li) => li.price_data.tax_behavior === "exclusive")).toBe(true);
  });

  it("asks for a billing address on local pickups, since nothing ships", async () => {
    const { dealId } = await confirmedDeal("Furniture");
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    expect(lastSession().billing_address_collection).toBe("required");
  });

  it("charges no tax outside Texas", async () => {
    const { dealId } = await paidDeal();
    expect(await payFor(dealId)).toMatchObject({ taxCents: 0, taxState: "IL" });
  });

  it("test mode still works before Stripe Tax is set up; a live key refuses to take payment", async () => {
    taxStatus = "pending";
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    expect(lastSession().automatic_tax).toBeUndefined();
    const key = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = "sk_live_test_only";
    try {
      await expect(payments.startCheckout(dealId, "maya", "https://yabe.test")).rejects.toThrow(/sales tax isn't set up/);
    } finally {
      process.env.STRIPE_SECRET_KEY = key;
    }
  });

  it("a tax amount that doesn't add up is refunded", async () => {
    taxRate = 0.0825;
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    const p = await payFor(dealId);
    overrideAmount = p.totalCents + 1; // missing the tax Stripe reported
    try {
      await payments.onCheckoutCompleted(p.checkoutSessionId);
    } finally {
      overrideAmount = null;
    }
    expect(called("refunds.create")).toHaveLength(1);
    expect(await stage(dealId)).toBe("confirmed");
  });

  it("a full refund gives back all the tax", async () => {
    const { dealId } = await texasPaidDeal();
    await payments.staffCancelDeal(dealId, "staff", "The package was lost in transit.");
    const p = await payFor(dealId);
    expect(p).toMatchObject({ status: "refunded", refundedCents: p.totalCents, taxRefundedCents: p.taxCents });
  });

  it("a partial refund gives back the tax on that part; the seller's payout doesn't change", async () => {
    const { dealId } = await texasPaidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.");
    await payments.resolveDispute(dealId, "staff", { kind: "partial", refundCents: 20_00 }, "Small scuff: $20 back, keep them.");
    expect(called("refunds.create").at(-1)!.args[0]).toMatchObject({ amount: 20_00 + 1_65 }); // 8.25% of $20
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 73_60 });
    const p = await payFor(dealId);
    expect(p).toMatchObject({ refundedCents: 21_65, taxRefundedCents: 1_65 });
  });

  it("buyer at fault: Yabe keeps shipping, protection and the tax on them", async () => {
    const { dealId } = await texasPaidDeal();
    const before = await payFor(dealId);
    await payments.staffCancelDeal(dealId, "staff", "Buyer changed their mind after paying.", "buyer");
    const keptPreTax = before.shippingCents + before.protectionCents;
    const keptTax = Math.round((before.taxCents * keptPreTax) / (before.totalCents - before.taxCents));
    const refund = before.totalCents - keptPreTax - keptTax;
    expect(called("refunds.create")[0].args[0]).toMatchObject({ amount: refund });
    const p = await payFor(dealId);
    expect(p.taxRefundedCents).toBe(before.taxCents - keptTax);
  });
});
