import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { deal, dispute, emailOutbox, listing, payment, user } from "@/db/schema";

// A stand-in for Stripe that records what Yabe asks it to do.
const calls: { method: string; args: unknown[] }[] = [];
let sessionCount = 0;
// What each fake checkout session charges, so retrieve() can report it like Stripe.
const sessionTotals = new Map<string, number>();
let overrideAmount: number | null = null;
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
      retrieve: record("sessions.retrieve", (id) => ({
        id,
        payment_status: "paid",
        amount_total: overrideAmount ?? sessionTotals.get(id as string),
        currency: "usd",
        collected_information: {
          shipping_details: {
            name: "Maya Lopez",
            address: { line1: "1 W Elm St", city: "Chicago", state: "IL", postal_code: "60610", country: "US" },
          },
        },
        payment_intent: { id: `pi_for_${id}`, latest_charge: `ch_for_${id}` },
      })),
    },
  },
  refunds: { create: record("refunds.create", () => ({ id: "re_1" })) },
  transfers: { create: record("transfers.create", () => ({ id: "tr_1" })) },
};
vi.mock("@/lib/stripe", () => ({ getStripe: () => fakeStripe, stripeConfigured: () => true }));

// A stand-in for Shippo.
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
  it("charges price + 3% protection and holds it", async () => {
    const { dealId } = await confirmedDeal();
    const url = await payments.startCheckout(dealId, "maya", "https://yabe.test");
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test/);
    const params = called("sessions.create")[0].args[0] as { line_items: { price_data: { unit_amount: number } }[] };
    // Item, shipping quote (sneakers within the region), 3% protection.
    expect(params.line_items.map((li) => li.price_data.unit_amount)).toEqual([100_00, 12_00, 3_00]);

    await expect(payments.startCheckout(dealId, "jordan", "https://yabe.test")).rejects.toThrow(/Only the buyer/);

    const [p] = await db.select().from(payment).where(eq(payment.dealId, dealId));
    expect(p).toMatchObject({ totalCents: 115_00, status: "pending" });
    await payments.onCheckoutCompleted(p.checkoutSessionId);
    await payments.onCheckoutCompleted(p.checkoutSessionId); // webhooks can repeat
    expect(await stage(dealId)).toBe("paid");
    const [after] = await db.select().from(payment).where(eq(payment.id, p.id));
    expect(after).toMatchObject({ status: "succeeded", chargeId: `ch_for_${p.checkoutSessionId}` });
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
    expect(params.line_items.map((li) => li.price_data.unit_amount)).toEqual([90_00, 12_00, 2_70]);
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
    expect(await payments.labelLinkForSeller(dealId, "maya")).toBeNull(); // buyer can't fetch the label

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
    await payments.resolveDispute(dealId, "staff", "seller", "The scuff shows in the seller's photos before shipping.");
    expect(called("transfers.create")[0].args[0]).toMatchObject({ amount: 92_00, destination: "acct_jordan" });
    expect(await stage(dealId)).toBe("completed");
    const [x] = await db.select().from(dispute).where(eq(dispute.dealId, dealId));
    expect(x).toMatchObject({ status: "resolved", decision: "seller", resolvedById: "staff" });
    expect((await getMessages(dealId)).at(-1)?.body).toContain("decided for the seller");
    // Settled once only.
    await expect(payments.resolveDispute(dealId, "staff", "buyer", "Changed my mind about it.")).rejects.toThrow(/no open problem/);
  });

  it("refunds everything the buyer paid when staff decide for them", async () => {
    const { dealId, listingId } = await disputedDeal();
    await payments.resolveDispute(dealId, "staff", "buyer", "The seller's photos didn't show the scuff.");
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
    await expect(payments.resolveDispute(dealId, "staff", "buyer", "No problem was reported here.")).rejects.toThrow(/no open problem/);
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
      await payments.resolveDispute(dealId, "staff", "seller", "The scuff shows in the seller's photos.");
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
