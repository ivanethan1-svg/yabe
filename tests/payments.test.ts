import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { deal, dispute, emailOutbox, shipment, listing, moneyEntry, moneyIssue, payment, sellerCharge, sellerChargeCollection, staffAction, stripeEvent, user } from "@/db/schema";

// A stand-in for Stripe that records what Yabe asks it to do.
const calls: { method: string; args: unknown[] }[] = [];
let sessionCount = 0;
// What each fake checkout session charges, so retrieve() can report it like Stripe.
const sessionTotals = new Map<string, number>();
let overrideAmount: number | null = null;
// What each fake charge took and has had refunded, by checkout session id.
const chargedOn = new Map<string, number>();
const refundedOn = new Map<string, number>();
let refundCount = 0;
let transferCount = 0;
type FakeBt = { id: string; type: string; reporting_category: string; amount: number; fee: number; net: number; currency: string; created: number; source: string | null; description: string | null };
let stripeHistory: FakeBt[] = [];
let stripeAvailable = 0;
let stripePending = 0;
let payoutInterval = "manual";
let transfersMade: { id: string; transfer_group?: string; amount: number; metadata: Record<string, string>; reversed: boolean }[] = [];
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
        chargedOn.set(id as string, overrideAmount ?? subtotal + tax);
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
  // Yabe's own Stripe balance, its history, and its payout setting (for the books checks).
  balanceTransactions: {
    list: (params: { created: { gte: number } }) =>
      (async function* () {
        yield* stripeHistory.filter((bt) => bt.created >= params.created.gte);
      })(),
  },
  balance: {
    retrieve: record("balance.retrieve", () => ({ available: [{ amount: stripeAvailable, currency: "usd" }], pending: [{ amount: stripePending, currency: "usd" }] })),
  },
  balanceSettings: {
    retrieve: record("balanceSettings.retrieve", () => ({ payments: { payouts: { schedule: { interval: payoutInterval }, status: "enabled" } } })),
  },
  payouts: { create: record("payouts.create", (params) => ({ id: "po_1", ...(params as object) })) },
  webhooks: {
    constructEvent: (body: string, sig: string) => {
      if (sig !== "good") throw new Error("bad signature");
      return JSON.parse(body);
    },
  },
  // Refunds and transfers are remembered like Stripe does, so Yabe's double-pay checks can ask.
  refunds: {
    create: record("refunds.create", (params) => {
      const { payment_intent, amount } = params as { payment_intent: string; amount?: number };
      const cs = payment_intent.replace("pi_for_", "");
      const charged = chargedOn.get(cs) ?? 0;
      const amt = amount ?? charged - (refundedOn.get(cs) ?? 0);
      refundedOn.set(cs, (refundedOn.get(cs) ?? 0) + amt);
      return { id: `re_${++refundCount}`, amount: amt };
    }),
  },
  charges: {
    retrieve: record("charges.retrieve", (id) => {
      const cs = String(id).replace("ch_for_", "");
      return { id, amount: chargedOn.get(cs) ?? 0, amount_refunded: refundedOn.get(cs) ?? 0, balance_transaction: { fee: 3_65 } };
    }),
  },
  transfers: {
    create: record("transfers.create", (params) => {
      const t = { id: `tr_${++transferCount}`, reversed: false, ...(params as object) } as { id: string; transfer_group?: string; amount: number; metadata: Record<string, string>; reversed: boolean };
      transfersMade.push(t);
      return t;
    }),
    list: record("transfers.list", (params) => ({
      data: transfersMade.filter((t) => t.transfer_group === (params as { transfer_group: string }).transfer_group),
    })),
    retrieve: record("transfers.retrieve", (id) => {
      const t = transfersMade.find((x) => x.id === id);
      return { ...t, amount_reversed: reversedOn.get(id as string) ?? 0 };
    }),
    createReversal: record("transfers.createReversal", (id, params) => {
      if (reversalFails) throw new Error("Insufficient funds in the connected account's balance");
      const amount = (params as { amount: number }).amount;
      reversedOn.set(id as string, (reversedOn.get(id as string) ?? 0) + amount);
      const n = ++reversalCount;
      return { id: n === 1 ? `trr_for_${id}` : `trr_${n}_for_${id}`, amount, transfer: id };
    }),
  },
  disputes: { update: record("disputes.update", (id) => ({ id })) },
};
let reversalFails = false;
const reversedOn = new Map<string, number>();
let reversalCount = 0;
// Webhooks send emails "after the response"; in tests, right away.
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: (fn: () => unknown) => void fn() }));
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
const refundLabel = vi.fn<(tx: string) => Promise<string>>(async () => "SUCCESS");
vi.mock("@/lib/shippo", () => {
  class LabelError extends Error {}
  class OverBudgetError extends LabelError {
    constructor(readonly costCents: number) {
      super("over budget");
    }
  }
  return {
    shippoConfigured: () => shippoOn,
    buyLabel: (o: unknown) => buyLabel(o),
    labelUrl: async (_tx: string, qr?: boolean) => (qr ? "https://shippo.test/qr.png" : "https://shippo.test/label.pdf"),
    trackingStatus: async () => carrierStatus,
    cheapestRateCents: (o: unknown) => cheapestRate(o),
    refundLabel: (tx: string) => refundLabel(tx),
    LabelError,
    OverBudgetError,
  };
});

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
  reversalFails = false;
  reversedOn.clear();
  reversalCount = 0;
  shippoOn = false;
  chargedOn.clear();
  refundedOn.clear();
  transfersMade = [];
  taxRate = 0;
  taxStatus = "active";
  overrideAmount = null;
  stripeHistory = [];
  stripeAvailable = 0;
  stripePending = 0;
  payoutInterval = "manual";
  await db.execute(
    sql`truncate table "email_outbox", "rate_limit", "dispute", "payment", "message", "deal", "listing", "user", "money_entry", "money_issue", "money_sync", "stripe_event" cascade`,
  );
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    // An established seller: past the new-seller payout wait (tested on its own below).
    { id: "jordan", name: "Jordan", email: "jordan@example.com", stripeAccountId: "acct_jordan", payoutsEnabled: true, paidSales: 3 },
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
    const params = called("sessions.create")[0].args[0] as { line_items: { price_data: { unit_amount: number } }[]; customer_email?: string };
    expect(params.customer_email).toBe("maya@example.com"); // filled in so the buyer doesn't retype it
    expect((await getDealForUser(dealId, "maya"))!.paidTotalCents).toBeNull();
    // Item, shipping quote (sneakers within the region), 3% protection.
    expect(params.line_items.map((li) => li.price_data.unit_amount)).toEqual([100_00, 12_00, 3_50]);

    await expect(payments.startCheckout(dealId, "jordan", "https://yabe.test")).rejects.toThrow(/Only the buyer/);

    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ totalCents: 115_50, status: "pending" });
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    await payments.onCheckoutCompleted(p.checkoutSessionId); // webhooks can repeat
    expect(await stage(dealId)).toBe("paid");
    // The deal page shows what was actually paid.
    expect(await getDealForUser(dealId, "maya")).toMatchObject({ paidTotalCents: 115_50, paidTaxCents: 0 });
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
    const params = called("sessions.create")[0].args[0] as { line_items: { price_data: { unit_amount: number } }[]; customer_email?: string };
    expect(params.customer_email).toBe("maya@example.com"); // filled in so the buyer doesn't retype it
    expect((await getDealForUser(dealId, "maya"))!.paidTotalCents).toBeNull();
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

describe("seller labels", () => {
  const from = { name: "Jordan", street1: "5 Main St", city: "Evanston", state: "IL", zip: "60201", phone: "3125550100" };
  const subjectsTo = async (to: string) =>
    (await db.select().from(emailOutbox).where(eq(emailOutbox.to, to))).map((e) => e.subject);
  const lastOpts = () => buyLabel.mock.calls.at(-1)![0] as { parcel: { lb: number; inches: number[] }; print: string; maxCostCents?: number };

  it("buys Yabe's box size with no limit, remembers the print choice, and emails both sides", async () => {
    const { dealId } = await paidDeal();
    await payments.buyYabeLabel(dealId, "jordan", from, { print: "qr" });
    const opts = lastOpts();
    expect(opts.parcel).toEqual({ lb: 4, inches: [14, 10, 6] }); // sneakers
    expect(opts.print).toBe("qr");
    expect(opts.maxCostCents).toBe(Infinity); // Yabe's own guess: Yabe always pays
    const [j] = await db.select().from(user).where(eq(user.id, "jordan"));
    expect(j.labelPrint).toBe("qr");
    const [s] = await db.select().from(shipment).where(eq(shipment.dealId, dealId));
    expect(s).toMatchObject({ labelPrint: "qr", parcel: { lb: 4, inches: [14, 10, 6] } });
    expect(await subjectsTo("jordan@example.com")).toContainEqual(expect.stringMatching(/QR code is ready/));
    expect(await subjectsTo("maya@example.com")).toContainEqual(expect.stringMatching(/made the shipping label/));
    expect(await payments.labelLinkFor(dealId, "jordan", true)).toBe("https://shippo.test/qr.png");
  });

  it("a different box may cost up to $10 more than the buyer paid", async () => {
    const { dealId } = await paidDeal();
    const [d] = await db.select().from(deal).where(eq(deal.id, dealId));
    await payments.buyYabeLabel(dealId, "jordan", from, { box: { lb: 9, inches: [20, 14, 10] }, print: "paper" });
    expect(lastOpts().maxCostCents).toBe(d.shippingCents + 10_00);
    expect(lastOpts().parcel).toEqual({ lb: 9, inches: [20, 14, 10] });
  });

  it("explains when the seller's box costs too much, and nothing is bought", async () => {
    const { dealId } = await paidDeal();
    const { OverBudgetError } = await import("@/lib/shippo");
    buyLabel.mockRejectedValueOnce(new OverBudgetError(45_00));
    await expect(
      payments.buyYabeLabel(dealId, "jordan", from, { box: { lb: 40, inches: [30, 30, 30] }, print: "paper" }),
    ).rejects.toThrow(/costs \$45\b.*covers up to \$10 more/);
    expect(await stage(dealId)).toBe("paid");
  });

  it("the seller can cancel an unscanned label and make a new one", async () => {
    const { dealId } = await paidDeal();
    carrierStatus = "PRE_TRANSIT";
    try {
      await payments.buyYabeLabel(dealId, "jordan", from);
      await expect(payments.cancelYabeLabel(dealId, "maya")).rejects.toThrow(/Only the seller/);
      await payments.cancelYabeLabel(dealId, "jordan");
      expect(refundLabel).toHaveBeenLastCalledWith("shippo_tx_1");
      expect(await stage(dealId)).toBe("paid");
      expect(await db.select().from(shipment).where(eq(shipment.dealId, dealId))).toHaveLength(0);
      await payments.buyYabeLabel(dealId, "jordan", from); // a new label works
      expect(await stage(dealId)).toBe("shipped");
    } finally {
      carrierStatus = "TRANSIT";
    }
  });

  it("can't cancel a label USPS already scanned", async () => {
    const { dealId } = await paidDeal();
    await payments.buyYabeLabel(dealId, "jordan", from);
    carrierStatus = "TRANSIT";
    await expect(payments.cancelYabeLabel(dealId, "jordan")).rejects.toThrow(/already scanned/);
    expect(await stage(dealId)).toBe("shipped");
  });

  it("tells the buyer once when USPS first scans it", async () => {
    const { dealId } = await paidDeal();
    await payments.buyYabeLabel(dealId, "jordan", from);
    await payments.onTrackingUpdate("9400100000000000000001");
    await payments.onTrackingUpdate("9400100000000000000001");
    const onItsWay = (await subjectsTo("maya@example.com")).filter((t) => /on its way/.test(t));
    expect(onItsWay).toHaveLength(1);
  });

  it("an unscanned label gets a reminder, then the deal is cancelled and refunded", async () => {
    const { dealId } = await paidDeal();
    shippoOn = true;
    carrierStatus = "PRE_TRANSIT";
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      await payments.buyYabeLabel(dealId, "jordan", from);
      // Before the ship-by date: nothing happens.
      expect((await payments.handleUnscannedLabels(later(1))).reminded.done).toHaveLength(0);
      const r1 = await payments.handleUnscannedLabels(later(6));
      expect(r1.reminded.done).toEqual([dealId]);
      expect(r1.cancelled.done).toHaveLength(0); // never on the same day as the reminder
      expect(await subjectsTo("jordan@example.com")).toContainEqual(expect.stringMatching(/hasn't scanned/));
      // Reminded once only.
      expect((await payments.handleUnscannedLabels(later(6.5))).reminded.done).toHaveLength(0);
      const r2 = await payments.handleUnscannedLabels(later(8));
      expect(r2.cancelled.done).toEqual([dealId]);
      expect(await stage(dealId)).toBe("cancelled");
      expect(refundLabel).toHaveBeenLastCalledWith("shippo_tx_1");
      expect(called("refunds.create")).toHaveLength(1); // the buyer got their money back
      expect(await adminSubjects()).toContainEqual(expect.stringMatching(/label never scanned/));
    } finally {
      shippoOn = false;
      carrierStatus = "TRANSIT";
      delete process.env.ADMIN_EMAILS;
    }
  });

  it("a scanned package is never cancelled for no scan", async () => {
    const { dealId } = await paidDeal();
    shippoOn = true;
    carrierStatus = "TRANSIT";
    try {
      await payments.buyYabeLabel(dealId, "jordan", from);
      await payments.handleUnscannedLabels(later(6));
      expect(await payments.handleUnscannedLabels(later(10))).toMatchObject({ reminded: { done: [] }, cancelled: { done: [] } });
      expect(await stage(dealId)).toBe("shipped");
    } finally {
      shippoOn = false;
    }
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

  it("counts a local pickup as picked up when the seller enters the buyer's pickup code", async () => {
    const { pickupCode } = await import("@/lib/pickup-code");
    const { dealId } = await paidDeal("Furniture");
    const code = pickupCode(dealId);
    const wrong = code === "0000" ? "0001" : "0000";
    await expect(payments.handOverWithCode(dealId, "jordan", wrong)).rejects.toThrow(/not the buyer's pickup code/);
    expect(await stage(dealId)).toBe("paid");
    await expect(payments.handOverWithCode(dealId, "maya", code)).rejects.toThrow(/Only the seller/);
    await payments.handOverWithCode(dealId, "jordan", code);
    expect(await stage(dealId)).toBe("delivered");
    // The buyer still gets the full 3-day problem window from now.
    expect(await payments.releaseDuePayouts(later(2))).toEqual({ released: 0, failed: [] });
  });

  it("stops guessing at pickup codes after 5 wrong tries", async () => {
    const { pickupCode } = await import("@/lib/pickup-code");
    const { dealId } = await paidDeal("Furniture");
    const code = pickupCode(dealId);
    const wrong = code === "0000" ? "0001" : "0000";
    for (let i = 0; i < 5; i++) await expect(payments.handOverWithCode(dealId, "jordan", wrong)).rejects.toThrow(/not the buyer's/);
    await expect(payments.handOverWithCode(dealId, "jordan", code)).rejects.toThrow(/Too many wrong codes/);
    expect(await stage(dealId)).toBe("paid");
  });

  it("sends a pickup marked handed over without the code to staff if the buyer says nothing for 3 days", async () => {
    const { dealId } = await paidDeal("Furniture");
    await payments.markHandedOver(dealId, "jordan");
    expect((await payments.escalateUnconfirmedPickups(later(2))).done).toHaveLength(0);
    expect((await payments.escalateUnconfirmedPickups(later(3.1))).done).toEqual([dealId]);
    // Never "picked up" on the seller's word alone: the money waits for staff.
    expect(await stage(dealId)).toBe("disputed");
    const [d] = await db.select().from(dispute).where(eq(dispute.dealId, dealId));
    expect(d).toMatchObject({ openedById: "jordan", status: "open" });
    expect(d.reason).toMatch(/^Pickup not confirmed/);
    expect(await payments.releaseDuePayouts(later(30))).toEqual({ released: 0, failed: [] });
    expect((await db.select().from(emailOutbox)).some((e) => e.subject.startsWith("Yabe is reviewing the pickup"))).toBe(true);
  });

  it("lets the seller enter the code after marking a pickup handed over without it", async () => {
    const { pickupCode } = await import("@/lib/pickup-code");
    const { dealId } = await paidDeal("Furniture");
    await payments.markHandedOver(dealId, "jordan");
    await payments.handOverWithCode(dealId, "jordan", pickupCode(dealId));
    expect(await stage(dealId)).toBe("delivered");
  });

  it("needs a photo from the buyer before a not-as-described report", async () => {
    const { sendMessage } = await import("@/lib/deals");
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899299");
    await payments.markDelivered(dealId);
    await expect(payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.", "not_as_described")).rejects.toThrow(/photo of the problem/);
    await sendMessage(dealId, "jordan", { photoKey: "deals/x/seller.jpg" }); // the seller's photo doesn't count
    await expect(payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.", "not_as_described")).rejects.toThrow(/photo of the problem/);
    await sendMessage(dealId, "maya", { photoKey: "deals/x/scuff.jpg" });
    await payments.reportProblem(dealId, "maya", "The left shoe has a big scuff.", "not_as_described");
    expect(await stage(dealId)).toBe("disputed");
    const [d] = await db.select().from(dispute).where(eq(dispute.dealId, dealId));
    expect(d.reason).toBe("Not as described: The left shoe has a big scuff.");
  });

  it("won't let a buyer pay for a new deal while their bank disputes another", async () => {
    const first = await paidDeal();
    await db.update(deal).set({ chargeback: "open" }).where(eq(deal.id, first.dealId));
    const { hasOpenChargeback } = await import("@/lib/deals");
    expect(await hasOpenChargeback(db, "maya")).toBe(true);
    expect(await hasOpenChargeback(db, "jordan")).toBe(false);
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
      // The seller gets 2 days to check what came back before the refund.
      expect(await stage(dealId)).toBe("returning");
      expect(called("refunds.create")).toHaveLength(0);
      await payments.onTrackingUpdate("9400100000000000000099"); // a repeat message changes nothing
      await expect(payments.acceptReturn(dealId, "maya")).rejects.toThrow(/Only the seller/);
      await payments.acceptReturn(dealId, "jordan");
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

describe("chargeback that arrives before the payment is recorded", () => {
  it("fails so Stripe sends it again, then works once the payment is in", async () => {
    const { dealId, sessionId } = await paidDeal();
    const cb = { id: "du_early", charge: "ch_not_yet", payment_intent: "pi_not_yet", amount: 115_00, reason: "fraudulent", status: "needs_response" };
    await expect(payments.onChargebackOpened(cb as never)).rejects.toThrow(/no Yabe payment recorded/);
    expect(called("disputes.update")).toEqual([]);
    await payments.onChargebackOpened({ ...cb, charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}` } as never);
    const [d] = await db.select().from(deal).where(eq(deal.id, dealId));
    expect(d).toMatchObject({ chargeback: "open", chargebackDisputeId: "du_early" });
  });
});

describe("chargebacks after the seller was paid", () => {
  async function lostAfterPayout() {
    const { sendMessage } = await import("@/lib/deals");
    const { dealId, sessionId } = await paidDeal();
    await sendMessage(dealId, "jordan", { body: "Shipping it today" });
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    const cb = { id: "du_1", charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}`, amount: 115_00, reason: "product_not_received", status: "needs_response" };
    await payments.onChargebackOpened(cb as never);
    await payments.onChargebackClosed({ ...cb, status: "lost" } as never);
    calls.length = 0;
    return { dealId, sessionId };
  }
  const dealRow = async (id: string) => (await db.select().from(deal).where(eq(deal.id, id)))[0];

  it("fills in Stripe's evidence form from the deal, without submitting it", async () => {
    const { sendMessage } = await import("@/lib/deals");
    const { dealId, sessionId } = await paidDeal();
    await sendMessage(dealId, "maya", { body: "Can you ship by Friday?" });
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.onChargebackOpened({ id: "du_7", charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}`, amount: 115_00, reason: "fraudulent", status: "needs_response" } as never);
    const [id, params] = called("disputes.update")[0].args as [string, { submit: boolean; evidence: Record<string, string> }];
    expect(id).toBe("du_7");
    expect(params.submit).toBe(false);
    expect(params.evidence).toMatchObject({ shipping_carrier: "USPS", shipping_tracking_number: "9400111899223", customer_email_address: "maya@example.com" });
    expect(params.evidence.uncategorized_text).toMatch(/Buyer \(Maya\): Can you ship by Friday\?/);
    expect(params.evidence.uncategorized_text).toMatch(/Delivered: \d{4}-/);
    expect((await dealRow(dealId)).chargebackDisputeId).toBe("du_7");
  });

  it("seller at fault: takes the payout back from the seller's Stripe account and books it", async () => {
    const admin = await import("@/lib/admin");
    const { dealId } = await lostAfterPayout();
    expect((await admin.needsAttention()).map((a) => a.id)).toEqual([dealId]);
    await payments.settleLostChargeback(dealId, "staff", "recovered", "The box arrived empty, per the carrier's weight.");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(called("transfers.createReversal")[0].args.slice(0, 2)).toEqual([p.transferId, { amount: 92_00, metadata: { deal_id: dealId, reason: "lost_chargeback" } }]);
    expect(await dealRow(dealId)).toMatchObject({ chargebackOutcome: "recovered", chargebackRecoveredCents: 92_00 });
    const [e] = await db.select().from(moneyEntry).where(eq(moneyEntry.kind, "seller_clawback"));
    expect(e).toMatchObject({ key: `reversal:trr_for_${p.transferId}`, stripeCents: 92_00 });
    expect(await admin.needsAttention()).toEqual([]);
    await expect(payments.settleLostChargeback(dealId, "staff", "recovered", "Trying a second time here.")).rejects.toThrow(/already settled/);
    expect(called("transfers.createReversal")).toHaveLength(1);
  });

  it("if Stripe can't take it back, the seller owes it from later payouts and staff are told", async () => {
    const { dealId } = await lostAfterPayout();
    reversalFails = true;
    await payments.settleLostChargeback(dealId, "staff", "recovered", "Seller sent a fake, per the photos.");
    const [c] = await db.select().from(sellerCharge).where(eq(sellerCharge.dealId, dealId));
    expect(c).toMatchObject({ sellerId: "jordan", amountCents: 92_00 });
    expect((await db.select().from(moneyIssue)).map((i) => i.key)).toEqual([`clawback-failed:${dealId}`]);
    expect(await dealRow(dealId)).toMatchObject({ chargebackOutcome: "recovered", chargebackRecoveredCents: 0 });
  });

  it("seller did everything right: Yabe takes the loss and nothing is taken back", async () => {
    const { dealId } = await lostAfterPayout();
    await payments.settleLostChargeback(dealId, "staff", "absorbed", "Tracking and signature show it arrived.");
    expect(called("transfers.createReversal")).toHaveLength(0);
    expect((await dealRow(dealId)).chargebackOutcome).toBe("absorbed");
  });

  it("only after a lost chargeback, and not by staff on the deal", async () => {
    const { dealId } = await paidDeal();
    await expect(payments.settleLostChargeback(dealId, "staff", "recovered", "No chargeback here at all.")).rejects.toThrow(/no lost chargeback/);
    await expect(payments.settleLostChargeback(dealId, "jordan", "absorbed", "I'm the seller on this.")).rejects.toThrow(/another staff member/);
  });
});

describe("new sellers", () => {
  beforeEach(async () => {
    await db.update(user).set({ paidSales: 0 }).where(eq(user.id, "jordan"));
  });

  it("are paid 7 days after delivery, even when the buyer confirms sooner", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    expect(called("transfers.createReversal")).toHaveLength(0);
    expect(called("transfers.create")).toHaveLength(0);
    expect(await stage(dealId)).toBe("delivered");
    const view = (await getDealForUser(dealId, "maya"))!;
    expect(view.receiptConfirmed).toBe(true);
    await expect(payments.reportProblem(dealId, "maya", "Changed my mind about it")).rejects.toThrow(/confirmed it's as described/);
    await expect(payments.confirmReceipt(dealId, "maya")).rejects.toThrow(/already confirmed/);
    expect((await payments.releaseDuePayouts(later(4))).released).toBe(0);
    expect((await payments.releaseDuePayouts(later(8))).released).toBe(1);
    expect(called("transfers.create")).toHaveLength(1);
    const [j] = await db.select().from(user).where(eq(user.id, "jordan"));
    expect(j.paidSales).toBe(1);
  });

  it("buyer can still report a problem within 3 days while the payout waits", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    expect((await payments.releaseDuePayouts(later(4))).released).toBe(0);
    await payments.reportProblem(dealId, "maya", "It's the wrong colorway");
    expect(await stage(dealId)).toBe("disputed");
  });

  it("after 3 paid sales, the normal 3 days apply", async () => {
    await db.update(user).set({ paidSales: 3 }).where(eq(user.id, "jordan"));
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    expect((await payments.releaseDuePayouts(later(4))).released).toBe(1);
  });
});

describe("card check over $500", () => {
  it("asks the buyer's bank to confirm the card on high-value deals only", async () => {
    const small = await confirmedDeal();
    await payments.startCheckout(small.dealId, "maya", "https://yabe.test");
    expect(called("sessions.create")[0].args[0]).not.toHaveProperty("payment_method_options");
    await db.update(listing).set({ status: "closed" }).where(eq(listing.id, small.listingId));
    const big = await confirmedDeal();
    await db.update(deal).set({ priceCents: 600_00 }).where(eq(deal.id, big.dealId));
    await payments.startCheckout(big.dealId, "maya", "https://yabe.test");
    expect(called("sessions.create")[1].args[0]).toMatchObject({ payment_method_options: { card: { request_three_d_secure: "any" } } });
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

  it("holds a suspended seller's payout for staff instead of paying it", async () => {
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    const admin = await import("@/lib/admin");
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await admin.suspendMember("staff", "jordan");
    // The buyer's "it's as described" is saved, but nothing is sent.
    await payments.confirmReceipt(dealId, "maya");
    expect(called("transfers.create")).toHaveLength(0);
    expect(await stage(dealId)).toBe("delivered");
    // The daily job doesn't pay either, and tells staff once.
    expect(await payments.releaseDuePayouts(later(4))).toEqual({ released: 0, failed: [] });
    expect(await payments.releaseDuePayouts(later(5))).toEqual({ released: 0, failed: [] });
    expect(called("transfers.create")).toHaveLength(0);
    expect((await db.select().from(moneyIssue)).map((i) => i.key)).toEqual([`suspended-payout:${dealId}`]);
    expect((await adminSubjects()).filter((s) => /suspended seller/.test(s))).toHaveLength(1);
    // Staff unsuspend: the next run pays.
    await admin.unsuspendMember("jordan");
    expect(await payments.releaseDuePayouts(later(6))).toEqual({ released: 1, failed: [] });
    expect(called("transfers.create")).toHaveLength(1);
    delete process.env.ADMIN_EMAILS;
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

// ---------------------------------------------------------------------------
// The books, the Stripe checks and the staff Money report
// ---------------------------------------------------------------------------

describe("the books", () => {
  const books = () => import("@/lib/books");
  const entries = async (dealId?: string) =>
    (await db.select().from(moneyEntry)).filter((e) => !dealId || e.dealId === dealId);
  /** Every account's net (debit - credit) across the given entries. */
  const nets = (es: (typeof moneyEntry.$inferSelect)[]) => {
    const n: Record<string, number> = {};
    for (const e of es) for (const l of e.lines) n[l.account] = (n[l.account] ?? 0) + l.debit - l.credit;
    return n;
  };
  const balanced = (es: (typeof moneyEntry.$inferSelect)[]) =>
    es.every((e) => e.lines.reduce((s, l) => s + l.debit - l.credit, 0) === 0);

  it("a finished sale: payment in, seller paid, the rest is Yabe's income", async () => {
    const { dealId } = await paidDeal();
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    let es = await entries(dealId);
    expect(es.map((e) => e.kind)).toEqual(["payment"]);
    expect(nets(es)).toMatchObject({ "Stripe balance": p.totalCents, "Deals in progress": -(p.totalCents - p.taxCents) });

    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    es = await entries(dealId);
    expect(es.map((e) => e.kind).sort()).toEqual(["deal_closed", "payment"]);
    expect(balanced(es)).toBe(true);
    const n = nets(es);
    expect(n["Deals in progress"]).toBe(0);
    expect(n["Stripe balance"]).toBe(p.totalCents - 92_00);
    expect(n["Seller fees"]).toBe(-8_00);
    expect(n["Buyer protection fees"]).toBe(-p.protectionCents);
    expect(n["Shipping charged"]).toBe(-p.shippingCents);
    expect(es.find((e) => e.kind === "deal_closed")?.stripeId).toBe(transfersMade[0].id);
  });

  it("a refund takes the money back out of the deal, and nothing becomes income", async () => {
    const { dealId } = await paidDeal();
    await payments.staffCancelDeal(dealId, "staff", "The package was lost in transit.");
    const es = await entries(dealId);
    expect(es.map((e) => e.kind).sort()).toEqual(["deal_closed", "payment", "refund"]);
    expect(balanced(es)).toBe(true);
    const n = nets(es);
    expect(n["Deals in progress"] ?? 0).toBe(0);
    expect(n["Stripe balance"] ?? 0).toBe(0);
    expect(Object.keys(n).filter((a) => n[a] !== 0)).toEqual([]);
  });

  it("buyer at fault: Yabe keeps the shipping and protection as income", async () => {
    const { dealId } = await paidDeal();
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    await payments.staffCancelDeal(dealId, "staff", "Buyer changed their mind after paying.", "buyer");
    const n = nets(await entries(dealId));
    expect(n["Deals in progress"] ?? 0).toBe(0);
    expect(n["Buyer protection fees"]).toBe(-p.protectionCents);
    expect(n["Shipping charged"]).toBe(-p.shippingCents);
  });

  it("sales tax is owed to the state until refunded, and never income", async () => {
    taxRate = 0.0825;
    try {
      const { dealId } = await paidDeal();
      const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
      expect(p.taxCents).toBeGreaterThan(0);
      await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
      await payments.markDelivered(dealId);
      await payments.reportProblem(dealId, "maya", "Box was crushed and one shoe is scuffed.");
      await payments.resolveDispute(dealId, "staff", { kind: "partial", refundCents: 20_00 }, "Scuffed: $20 back.");
      const es = await entries(dealId);
      expect(balanced(es)).toBe(true);
      const n = nets(es);
      const [after] = await db.select().from(payment).where(eq(payment.dealId, dealId));
      expect(n["Deals in progress"] ?? 0).toBe(0);
      expect(n["Sales tax owed"]).toBe(-(after.taxCents - after.taxRefundedCents));
      expect(n["Seller fees"]).toBe(-6_40); // 8% of the $80 the price came down to
    } finally {
      taxRate = 0;
    }
  });

  it("won't refund again if Stripe shows a refund Yabe doesn't know about", async () => {
    const { dealId, sessionId } = await paidDeal();
    refundedOn.set(sessionId, 50_00); // someone refunded $50 from the Stripe dashboard
    calls.length = 0;
    await expect(payments.staffCancelDeal(dealId, "staff", "The package was lost in transit.")).rejects.toThrow(/already refunded/);
    expect(called("refunds.create")).toHaveLength(0);
    expect(await stage(dealId)).toBe("paid");
    const issues = await db.select().from(moneyIssue);
    expect(issues.map((i) => i.key)).toEqual([expect.stringMatching(/^refund-mismatch:/)]);
  });

  it("won't pay a seller twice when Stripe already has the transfer", async () => {
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    // An earlier try sent it, then Yabe's database step failed.
    transfersMade.push({ id: "tr_earlier", transfer_group: dealId, amount: 92_00, metadata: { deal_id: dealId }, reversed: false });
    calls.length = 0;
    await payments.confirmReceipt(dealId, "maya");
    expect(called("transfers.create")).toHaveLength(0);
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p.transferId).toBe("tr_earlier");
    expect(await stage(dealId)).toBe("completed");
  });

  it("after a lost chargeback, staff end the deal without a second refund", async () => {
    const { dealId, sessionId } = await paidDeal();
    const cb = { charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}`, amount: 115_00, reason: "fraudulent", status: "needs_response" };
    await payments.onChargebackOpened(cb as never);
    await expect(payments.staffCancelDeal(dealId, "staff", "Ending this one after the bank decides.")).rejects.toThrow(/still deciding/);
    expect(await payments.refundUnshippedDeals(later(10))).toMatchObject({ done: [], failed: [] });
    await payments.onChargebackClosed({ ...cb, status: "lost" } as never);
    calls.length = 0;
    await payments.staffCancelDeal(dealId, "staff", "The bank gave the buyer their money back.");
    expect(called("refunds.create")).toHaveLength(0);
    expect(await stage(dealId)).toBe("refunded");
    const n = nets(await entries(dealId));
    expect(n["Deals in progress"] ?? 0).toBe(0);
  });

  it("refuses an entry that doesn't balance, and books each event once", async () => {
    const b = await books();
    await expect(
      db.transaction((tx) => b.book(tx, { key: "x", kind: "other", lines: [{ account: "Stripe balance", debit: 1, credit: 0 }], memo: "bad" })),
    ).rejects.toThrow(/Unbalanced/);
    const good = { key: "y", kind: "other", lines: [{ account: "Stripe balance", debit: 5, credit: 0 }, { account: "Suspense (to review)", debit: 0, credit: 5 }], memo: "ok" };
    expect(await db.transaction((tx) => b.book(tx, good))).toBe(true);
    expect(await db.transaction((tx) => b.book(tx, good))).toBe(false);
  });

  it("days follow Texas time, winter and summer", async () => {
    const b = await books();
    expect(b.dayStart("2026-12-10").toISOString()).toBe("2026-12-10T06:00:00.000Z");
    expect(b.dayStart("2026-07-04").toISOString()).toBe("2026-07-04T05:00:00.000Z");
    expect(b.bookDay(new Date("2026-12-11T05:59:00Z"))).toBe("2026-12-10");
  });
});

describe("checking the books against Stripe", () => {
  const sync = () => import("@/lib/stripe-sync");
  let n = 0;
  const bt = (type: string, amount: number, source: string | null, fee = 0, reporting_category = type): FakeBt => ({
    id: `txn_${++n}`,
    type,
    reporting_category,
    amount,
    fee,
    net: amount - fee,
    currency: "usd",
    created: Math.floor(Date.now() / 1000) - 60,
    source,
    description: null,
  });
  const soon = () => new Date(Date.now() + 60 * 60 * 1000);
  /** Stripe's balance as the sum of its history, plus `before` from earlier days. */
  const settle = (before = 0) => {
    stripeAvailable = before + stripeHistory.reduce((s, b) => s + b.net, 0);
  };

  async function completedSale() {
    const { dealId, sessionId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    return { dealId, sessionId, p };
  }

  it("matches every payment and transfer, books Stripe's fees and bank payouts, and adds up", async () => {
    const { p, sessionId } = await completedSale();
    stripeHistory.push(bt("charge", p.totalCents, `ch_for_${sessionId}`, 3_65), bt("transfer", -92_00, p.transferId), bt("payout", -5_00, "po_9"), bt("stripe_fee", -2_00, null, 0, "fee"));
    settle(1_000_00); // money from before the books started
    const r = await (await sync()).syncStripe(soon());
    expect(r).toMatchObject({ newIssues: 0, difference: 0 });
    const kinds = (await db.select().from(moneyEntry)).map((e) => e.kind).sort();
    expect(kinds).toEqual(["bank_payout", "card_fee", "deal_closed", "opening", "payment", "stripe_fee"]);
    const [paid] = await db.select().from(payment).where(eq(payment.id, p.id));
    expect(paid.stripeFeeCents).toBe(3_65);
    // Running it again books nothing twice.
    expect(await (await sync()).syncStripe(soon())).toMatchObject({ recorded: 0, newIssues: 0, difference: 0 });
  });

  it("flags a refund made in the Stripe dashboard, and parks it in Suspense", async () => {
    const { p, sessionId } = await completedSale();
    stripeHistory.push(bt("charge", p.totalCents, `ch_for_${sessionId}`, 3_65), bt("transfer", -92_00, p.transferId), bt("refund", -10_00, "re_dashboard"));
    settle();
    const r = await (await sync()).syncStripe(soon());
    expect(r.newIssues).toBe(1);
    expect(r.difference).toBe(0);
    const [issue] = await db.select().from(moneyIssue);
    expect(issue.message).toMatch(/refund was made in Stripe that Yabe didn't make/);
  });

  it("matches a payout Yabe took back from a seller after a lost chargeback", async () => {
    const { p, sessionId } = await completedSale();
    const cb = { id: "du_2", charge: `ch_for_${sessionId}`, payment_intent: `pi_for_${sessionId}`, amount: p.totalCents, reason: "fraudulent", status: "lost" };
    await payments.onChargebackClosed(cb as never);
    await payments.settleLostChargeback(p.dealId, "staff", "recovered", "Seller shipped an empty box.");
    stripeHistory.push(
      bt("charge", p.totalCents, `ch_for_${sessionId}`, 3_65),
      bt("transfer", -92_00, p.transferId),
      bt("adjustment", -p.totalCents, "du_2", 15_00, "dispute"),
      bt("transfer_refund", 92_00, `trr_for_${p.transferId}`),
    );
    settle();
    const r = await (await sync()).syncStripe(soon());
    expect(r).toMatchObject({ newIssues: 0, difference: 0 });
    const kinds = (await db.select().from(moneyEntry)).map((e) => e.kind).sort();
    expect(kinds).toEqual(["card_fee", "chargeback", "deal_closed", "opening", "payment", "seller_clawback"]);
  });

  it("flags money Yabe recorded that Stripe doesn't show", async () => {
    const { p, sessionId } = await completedSale();
    stripeHistory.push(bt("charge", p.totalCents, `ch_for_${sessionId}`, 3_65)); // no transfer in Stripe
    settle();
    const r = await (await sync()).syncStripe(soon());
    const keys = (await db.select().from(moneyIssue)).map((i) => i.key);
    expect(keys).toContain(`missing:close:${p.dealId}`);
    expect(r.newIssues).toBeGreaterThan(0);
  });

  it("a late payment record moves the money out of Suspense once it arrives", async () => {
    const { dealId } = await confirmedDeal();
    await payments.startCheckout(dealId, "maya", "https://yabe.test");
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    const total = p.totalCents;
    await (await sync()).syncStripe(new Date()); // the books start
    stripeHistory.push({ ...bt("charge", total, `ch_for_${p.checkoutSessionId}`, 3_00), created: Math.floor(Date.now() / 1000) + 1 });
    settle();
    await (await sync()).syncStripe(soon()); // the webhook hasn't come yet
    expect((await db.select().from(moneyIssue)).map((i) => i.key)).toEqual([`unmatched:payment:ch_for_${p.checkoutSessionId}`]);
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    const [issue] = await db.select().from(moneyIssue);
    expect(issue.resolvedAt).not.toBeNull();
    const all = await db.select().from(moneyEntry);
    const suspense = all.flatMap((e) => e.lines).reduce((s, l) => (l.account === "Suspense (to review)" ? s + l.debit - l.credit : s), 0);
    expect(suspense).toBe(0);
  });

  it("sends Yabe only its own share to the bank, never what open deals hold", async () => {
    const { dealId } = await paidDeal();
    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    stripeAvailable = 500_00;
    stripePending = 0;
    const r = await (await sync()).payYabeShare(new Date());
    expect(r.paid).toBe(500_00 - p.totalCents - 100_00);
    expect(called("payouts.create")[0].args[0]).toMatchObject({ amount: 500_00 - p.totalCents - 100_00, currency: "usd" });

    calls.length = 0;
    stripeAvailable = p.totalCents; // only the deal's money
    expect((await (await sync()).payYabeShare(new Date())).paid).toBe(0);
    expect(called("payouts.create")).toHaveLength(0);
  });

  it("won't pay out at all while Stripe sweeps the whole balance automatically", async () => {
    payoutInterval = "daily";
    stripeAvailable = 500_00;
    expect((await (await sync()).payYabeShare(new Date())).paid).toBe(0);
    expect(called("payouts.create")).toHaveLength(0);
    // The daily settings check is what raises it, once, and closes it when fixed.
    const { settingsCheck, raiseSettingIssues } = await import("@/lib/settings-check");
    const payouts = (await settingsCheck()).find((c) => c.key === "stripe:payouts")!;
    expect(payouts.ok).toBe(false);
    expect(payouts.detail).toMatch(/set the schedule to Manual/);
    expect(await raiseSettingIssues([payouts])).toBe(1);
    expect((await db.select().from(moneyIssue))[0].message).toMatch(/set the schedule to Manual/);
  });
});

describe("the Stripe webhook", () => {
  const post = async (event: object, sig = "good") => {
    const { POST } = await import("@/app/api/stripe/webhook/route");
    return POST(new Request("https://yabe.test/api/stripe/webhook", { method: "POST", body: JSON.stringify(event), headers: { "stripe-signature": sig } }));
  };

  it("refuses unsigned messages, handles each event once, and logs it", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    try {
      const { dealId } = await confirmedDeal();
      await payments.startCheckout(dealId, "maya", "https://yabe.test");
      const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
      const event = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: p.checkoutSessionId } } };
      expect((await post(event, "forged")).status).toBe(400);
      expect((await post(event)).status).toBe(200);
      calls.length = 0;
      expect(await (await post(event)).json()).toMatchObject({ duplicate: true });
      expect(called("sessions.retrieve")).toHaveLength(0);
      const [logged] = await db.select().from(stripeEvent);
      expect(logged).toMatchObject({ id: "evt_1", attempts: 2 });
      expect(logged.processedAt).not.toBeNull();
    } finally {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    }
  });
});

describe("the Money report", () => {
  it("builds one balanced Business Central entry per day, and a safe spreadsheet", async () => {
    const report = await import("@/lib/money-report");
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    const { bookDay } = await import("@/lib/books");
    const today = bookDay(new Date());
    const r = await report.moneyReport({ from: today, to: today });
    expect(r.journals).toHaveLength(1);
    const j = r.journals[0];
    expect(j.lines.reduce((s, l) => s + l.debit, 0)).toBe(j.lines.reduce((s, l) => s + l.credit, 0));
    expect(j.lines.find((l) => l.account === "Deals in progress")).toBeUndefined(); // in and out the same day
    expect(r.totalIncome).toBeGreaterThan(8_00);
    const csv = report.journalCsv(r.journals);
    expect(csv.split("\r\n")[0]).toBe('"Posting Date","Document No.","Account Type","Account No.","Account Name","Description","Debit Amount","Credit Amount"');
    expect(csv).toContain(`"YABE-${today.replaceAll("-", "")}"`);
    const detail = report.detailCsv([{ occurredAt: new Date(), kind: "other", dealId: null, stripeId: null, memo: "=HYPERLINK(\"x\")", lines: [{ account: "Stripe balance", debit: 1, credit: 0 }] }]);
    expect(detail).toContain(`"'=HYPERLINK(""x"")"`);
    expect(report.parseRange("2026-12-09", "2026-12-01")).toEqual({ from: "2026-12-09", to: "2026-12-09" });
    expect(report.parseRange("nope", null).from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("is staff only, and staff downloads are logged", async () => {
    const admin = await import("@/lib/admin");
    vi.spyOn(admin, "currentAdmin").mockResolvedValueOnce(null);
    const { GET } = await import("@/app/admin/money/csv/route");
    expect((await GET(new Request("https://yabe.test/admin/money/csv"))).status).toBe(404);
    // Support staff don't see the books; bookkeepers and owners do.
    vi.spyOn(admin, "currentAdmin").mockResolvedValueOnce({ id: "staff", staffRole: "support", twoFactorEnabled: true } as never);
    expect((await GET(new Request("https://yabe.test/admin/money/csv"))).status).toBe(404);
    vi.spyOn(admin, "currentAdmin").mockResolvedValueOnce({ id: "staff", staffRole: "books", twoFactorEnabled: true } as never);
    const res = await GET(new Request("https://yabe.test/admin/money/csv?kind=journal"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/csv/);
    const [log] = await db.select().from(staffAction);
    expect(log).toMatchObject({ staffId: "staff", action: "Downloaded the Business Central journal" });
  });
});

describe("the money flow on the Money page", () => {
  it("splits what's in Stripe into sellers', not-yet-Yabe's, the bank's, and what Yabe keeps", async () => {
    const { moneyFlow } = await import("@/lib/money-report");
    const input = {
      stripe: { available: 400_00, pending: 200_00, total: 600_00 },
      // One open $100 deal: buyer paid $125 incl. $9 tax; seller gets $92.
      openDeals: [{ sellerId: "jordan", priceCents: 100_00, heldCents: 125_00, taxCents: 9_00 }],
      taxCollected: 20_00,
      labelsThisMonth: { cents: 12_00, count: 2 },
      sellersPaidThisMonth: ["sam"],
    };
    const f = moneyFlow(input);
    expect(f.forSellers).toEqual({ cents: 92_00, deals: 1 });
    expect(f.notYetYabes).toBe(33_00);
    expect(f.toBank).toBe(600_00 - 125_00 - 100_00);
    expect(f.toBankToday).toBe(400_00 - 0 - 100_00); // the deal's money is covered by what's still arriving
    expect(f.costs.map((c) => c.cents)).toEqual([11_00, 12_00, 48, 4_00]);
    expect(f.keeps).toBe(f.toBank - (11_00 + 12_00 + 48 + 4_00));
    expect(f.shortfall).toBe(0);
    // Old test money from before the books started isn't Yabe's to send.
    expect(moneyFlow({ ...input, openingCents: 300_00 }).toBank).toBe(600_00 - 125_00 - 300_00 - 100_00);
  });
});

describe("resetting test data", () => {
  it("wipes deals, money and books but keeps accounts; refuses with live Stripe", async () => {
    const { resetTestData } = await import("@/lib/test-reset");
    const { dealId } = await paidDeal();
    await payments.markShipped(dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(dealId);
    await payments.confirmReceipt(dealId, "maya");
    expect((await db.select().from(moneyEntry)).length).toBeGreaterThan(0);

    const key = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = "sk_live_test_only";
    try {
      await expect(resetTestData()).rejects.toThrow(/live Stripe/);
    } finally {
      process.env.STRIPE_SECRET_KEY = key;
    }
    expect((await db.select().from(deal)).length).toBe(1);

    // Stripe's test data was deleted: the seller's account is gone.
    fakeStripe.v2.core.accounts.retrieve.mockImplementationOnce(async () => {
      throw Object.assign(new Error("No such account"), { statusCode: 404 });
    });
    expect(await resetTestData()).toMatchObject({ payoutsCleared: 1 });
    for (const t of [deal, listing, payment, moneyEntry, emailOutbox]) expect(await db.select().from(t)).toHaveLength(0);
    const people = await db.select().from(user);
    expect(people.map((u) => u.id).sort()).toEqual(["jordan", "maya", "staff"]);
    expect(people.find((u) => u.id === "jordan")).toMatchObject({ stripeAccountId: null, payoutsEnabled: false });
  });
});

describe("staff returns & chargebacks numbers", () => {
  let n = 0;
  async function delivered() {
    const ids = await paidDeal();
    await payments.markShipped(ids.dealId, "jordan", "USPS", `94001118993${String(++n).padStart(2, "0")}`);
    await payments.markDelivered(ids.dealId);
    return ids;
  }

  it("records who was at fault and when chargebacks open and close", async () => {
    const a = await delivered();
    await payments.reportProblem(a.dealId, "maya", "The box was empty when it came.");
    await payments.resolveDispute(a.dealId, "staff", { kind: "buyer", sellerAtFault: true }, "Seller sent an empty box.");
    const b = await delivered();
    await payments.reportProblem(b.dealId, "maya", "Never got it.");
    await payments.resolveDispute(b.dealId, "staff", { kind: "buyer", sellerAtFault: false }, "Lost by the carrier.");
    const c = await delivered();
    await payments.reportProblem(c.dealId, "maya", "Changed my mind, it's fine really.");
    await payments.staffCancelDeal(c.dealId, "staff", "Buyer's side.", "buyer");
    const faults = await db.select({ dealId: dispute.dealId, fault: dispute.fault }).from(dispute);
    expect(Object.fromEntries(faults.map((f) => [f.dealId, f.fault]))).toEqual({ [a.dealId]: "seller", [b.dealId]: "none", [c.dealId]: "buyer" });

    const d = await delivered();
    const cb = { id: "du_m1", created: 1_765_000_000, charge: `ch_for_${d.sessionId}`, payment_intent: `pi_for_${d.sessionId}`, amount: 118_25, reason: "fraudulent", status: "needs_response" };
    await payments.onChargebackOpened(cb as never);
    await payments.onChargebackClosed({ ...cb, status: "lost" } as never);
    const [row] = await db.select().from(deal).where(eq(deal.id, d.dealId));
    expect(row.chargebackOpenedAt?.toISOString()).toBe(new Date(1_765_000_000_000).toISOString());
    expect(row.chargebackClosedAt).toBeInstanceOf(Date);
  });

  it("counts returns, faults and chargebacks from the deals, and lists repeat members", async () => {
    const { returnMetrics } = await import("@/lib/returns");
    const a = await delivered();
    await payments.reportProblem(a.dealId, "maya", "The box was empty when it came.");
    await payments.resolveDispute(a.dealId, "staff", { kind: "buyer", sellerAtFault: true }, "Seller sent an empty box.");
    const b = await delivered();
    await payments.reportProblem(b.dealId, "maya", "A small scuff on the toe.");
    await payments.resolveDispute(b.dealId, "staff", { kind: "seller" }, "The scuff was in the photos.");
    await delivered(); // no problem
    const d = await delivered();
    const cb = { id: "du_m2", created: Math.floor(Date.now() / 1000), charge: `ch_for_${d.sessionId}`, payment_intent: `pi_for_${d.sessionId}`, amount: 118_25, reason: "fraudulent", status: "needs_response" };
    await payments.onChargebackOpened(cb as never);

    const m = await returnMetrics();
    const [r30] = m.returns;
    expect(r30).toMatchObject({ paid: 4, reported: 2, sellerPaid: 1, refunded: 1, moneyBack: 1, stillOpen: 0 });
    expect(r30.fault).toEqual({ buyer: 0, seller: 1, none: 0, unset: 0 });
    // The full refund: Stripe kept its $3.65 card fee; the seller's $5 cancellation fee came out of their next payout.
    const [c30] = m.costs;
    expect(c30).toMatchObject({ deals: 1, labelCents: 0, cardFeeCents: 3_65, keptCents: 0, collectedCents: 5_00, netCents: -1_35 });
    expect(m.chargebacks[0]).toMatchObject({ opened: 1, open: 1, won: 0, lost: 0 });
    // Maya: one chargeback filed + one report turned down. Jordan: at fault once + a chargeback on a sale.
    expect(m.offenders.map((o) => [o.memberId, o.total]).sort()).toEqual([["jordan", 2], ["maya", 2]]);
    expect(m.lists.moneyBack.map((x) => x.id)).toEqual([a.dealId]);
    expect(m.lists.chargebacks.map((x) => x.id)).toEqual([d.dealId]);
  });

  it("emails staff once when a member reaches 2 returns or chargebacks, and again only when they add one", async () => {
    const { alertRepeatTrouble } = await import("@/lib/returns");
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    const alerts = async () => (await db.select().from(emailOutbox)).filter((e) => /keep running into trouble|keeps running into trouble/.test(e.subject)).length;
    const a = await delivered();
    await payments.reportProblem(a.dealId, "maya", "A small scuff on the toe.");
    await payments.resolveDispute(a.dealId, "staff", { kind: "seller" }, "The scuff was in the photos.");
    expect(await alertRepeatTrouble()).toEqual({ alerted: 0 }); // one incident isn't a pattern
    const b = await delivered();
    await payments.reportProblem(b.dealId, "maya", "The laces are the wrong color.");
    await payments.resolveDispute(b.dealId, "staff", { kind: "seller" }, "The laces were in the photos.");
    expect(await alertRepeatTrouble()).toEqual({ alerted: 1 });
    expect(await alertRepeatTrouble()).toEqual({ alerted: 0 }); // not every day
    expect(await alerts()).toBe(1);
    const c = await delivered();
    await payments.reportProblem(c.dealId, "maya", "The box was dented a bit.");
    await payments.resolveDispute(c.dealId, "staff", { kind: "seller" }, "The item is fine.");
    expect(await alertRepeatTrouble()).toEqual({ alerted: 1 });
    expect(await alerts()).toBe(2);
  });
});

describe("seller checks a return before the refund", () => {
  async function returning(paidBy: "buyer" | "seller" = "seller") {
    const ids = await paidDeal();
    await payments.markShipped(ids.dealId, "jordan", "USPS", "9400111899223");
    await payments.markDelivered(ids.dealId);
    shippoOn = true;
    await db.update(user).set({ shipFrom: { name: "Jordan", street1: "1 Main St", city: "Evanston", state: "IL", zip: "60201", phone: "8475550100" } }).where(eq(user.id, "jordan"));
    await db.update(deal).set({ shipTo: { name: "Maya", street1: "1 W Elm St", city: "Chicago", state: "IL", zip: "60610", phone: "3125550199" } }).where(eq(deal.id, ids.dealId));
    await payments.reportProblem(ids.dealId, "maya", "Not the condition in the photos.");
    await payments.resolveDispute(ids.dealId, "staff", { kind: "return", returnPaidBy: paidBy }, "Send it back.");
    shippoOn = false;
    calls.length = 0;
    return ids;
  }

  it("refunds automatically 2 days after the return is delivered, not before", async () => {
    const { dealId } = await returning();
    const t0 = new Date();
    await payments.markReturnDelivered(dealId, t0);
    const [d] = await db.select().from(deal).where(eq(deal.id, dealId));
    expect(d.returnDeliveredAt).not.toBeNull();
    const day = 86_400_000;
    expect((await payments.refundInspectedReturns(new Date(t0.getTime() + 1.9 * day))).done).toHaveLength(0);
    expect(called("refunds.create")).toHaveLength(0);
    expect((await payments.refundInspectedReturns(new Date(t0.getTime() + 2.1 * day))).done).toEqual([dealId]);
    expect(await stage(dealId)).toBe("refunded");
    expect(called("refunds.create")).toHaveLength(1);
    const emails = await db.select().from(emailOutbox);
    expect(emails.some((e) => e.to === "jordan@example.com" && e.subject.startsWith("The return was delivered: check it"))).toBe(true);
  });

  it("can't be checked before it arrives", async () => {
    const { dealId } = await returning();
    await expect(payments.acceptReturn(dealId, "jordan")).rejects.toThrow(/hasn't been delivered/);
    await expect(payments.reportReturnProblem(dealId, "jordan", "Box was empty inside.")).rejects.toThrow(/hasn't been delivered/);
  });

  it("holds the refund when the seller says it isn't what they sent, and staff can pay the seller", async () => {
    const { dealId } = await returning("buyer");
    await payments.markReturnDelivered(dealId);
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      await payments.reportReturnProblem(dealId, "jordan", "The box came back with a different, worn pair.");
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
    expect(await stage(dealId)).toBe("disputed");
    const open = (await db.select().from(dispute).where(eq(dispute.dealId, dealId))).find((x) => x.status === "open");
    expect(open).toMatchObject({ openedById: "jordan" });
    const emails = await db.select().from(emailOutbox);
    expect(emails.some((e) => e.to === "staff@yabe.test" && e.subject.startsWith("A seller reported a problem with a return"))).toBe(true);
    expect(emails.some((e) => e.to === "maya@example.com" && e.subject.startsWith("The seller reported a problem with your return"))).toBe(true);
    // The daily job doesn't refund it while staff decide.
    expect((await payments.refundInspectedReturns(later(5))).done).toHaveLength(0);
    // It already came back once, so no second return.
    await expect(
      payments.resolveDispute(dealId, "staff", { kind: "return", returnPaidBy: "buyer" }, "Send it back again."),
    ).rejects.toThrow(/already returned/);
    await payments.resolveDispute(dealId, "staff", { kind: "seller" }, "The buyer kept the real item and sent back a different one.");
    expect(await stage(dealId)).toBe("completed");
    expect(called("refunds.create")).toHaveLength(0);
    expect(called("transfers.create")).toHaveLength(1);
  });
});

describe("old seller fees taken back from earlier payouts", () => {
  /** Jordan has a paid sale, then owes a fee for a deal they never shipped. */
  async function owesAfterPayout() {
    const sold = await paidDeal();
    await payments.markShipped(sold.dealId, "jordan", "USPS", "9400111899201");
    await payments.markDelivered(sold.dealId);
    await payments.confirmReceipt(sold.dealId, "maya");
    const missed = await paidDeal();
    await db.update(deal).set({ paidAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(deal.id, missed.dealId));
    await payments.cancelUnshipped(missed.dealId, "maya");
    calls.length = 0;
    return { sold, missed };
  }

  it("waits 14 days for a new payout, then reverses it from the latest one", async () => {
    const { sold, missed } = await owesAfterPayout();
    expect((await payments.collectStaleSellerCharges(later(13))).done).toHaveLength(0);
    expect(called("transfers.createReversal")).toHaveLength(0);
    const out = await payments.collectStaleSellerCharges(later(15));
    expect(out.done).toHaveLength(1);
    const [rev] = called("transfers.createReversal");
    expect(rev.args[0]).toBe(transfersMade[0].id);
    expect(rev.args[1]).toMatchObject({ amount: 5_00 });
    const [c] = await db.select().from(sellerCharge);
    expect(c).toMatchObject({ dealId: missed.dealId, collectedCents: 5_00 });
    expect(c.settledAt).not.toBeNull();
    const [col] = await db.select().from(sellerChargeCollection);
    expect(col).toMatchObject({ payoutDealId: sold.dealId, amountCents: 5_00 });
    expect(col.reversalId).toMatch(/^trr_/);
    const [entry] = await db.select().from(moneyEntry).where(eq(moneyEntry.kind, "seller_fee_reversal"));
    expect(entry).toMatchObject({ dealId: missed.dealId, stripeCents: 5_00, key: `reversal:${col.reversalId}` });
    expect(entry.lines).toContainEqual({ account: "Cancellation fees", debit: 0, credit: 5_00 });
    // Settled: nothing more happens on later runs.
    calls.length = 0;
    await payments.collectStaleSellerCharges(later(16));
    expect(called("transfers.createReversal")).toHaveLength(0);
  });

  it("tells staff once when Stripe can't take it back, and keeps it owed", async () => {
    await owesAfterPayout();
    reversalFails = true;
    process.env.ADMIN_EMAILS = "staff@yabe.test";
    try {
      await payments.collectStaleSellerCharges(later(15));
      await payments.collectStaleSellerCharges(later(16));
    } finally {
      delete process.env.ADMIN_EMAILS;
    }
    const [c] = await db.select().from(sellerCharge);
    expect(c.settledAt).toBeNull();
    const issues = await db.select().from(moneyIssue);
    expect(issues.filter((i) => i.key.startsWith("stale-fee:"))).toHaveLength(1);
    expect(issues[0].message).toMatch(/Insufficient funds/);
    const alerts = (await db.select().from(emailOutbox)).filter((e) => e.subject.startsWith("A seller owes Yabe a fee"));
    expect(alerts).toHaveLength(1);
    // Once it can be taken, the issue closes by itself.
    reversalFails = false;
    await payments.collectStaleSellerCharges(later(17));
    const [after] = await db.select().from(moneyIssue).where(eq(moneyIssue.key, `stale-fee:${c.id}`));
    expect(after.resolvedAt).not.toBeNull();
  });

  it("raises it for staff when the seller has no earlier payouts", async () => {
    const missed = await paidDeal();
    await db.update(deal).set({ paidAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(deal.id, missed.dealId));
    await payments.cancelUnshipped(missed.dealId, "maya");
    await payments.collectStaleSellerCharges(later(15));
    const [issue] = await db.select().from(moneyIssue);
    expect(issue.message).toMatch(/no earlier payouts/);
  });

  it("leaves waived fees alone", async () => {
    await owesAfterPayout();
    await db.update(sellerCharge).set({ waivedAt: new Date() });
    await payments.collectStaleSellerCharges(later(15));
    expect(called("transfers.createReversal")).toHaveLength(0);
  });
});
