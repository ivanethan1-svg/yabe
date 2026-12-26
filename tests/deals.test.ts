import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { listing, user } from "@/db/schema";
import {
  acceptListing,
  answerCounter,
  backOut,
  confirmDeal,
  counterOffer,
  DealError,
  dealPulse,
  getDealForUser,
  getMessages,
  listDealsForUser,
  photoKeyForUser,
  sendMessage,
  undoConfirm,
} from "@/lib/deals";
import { createListing } from "@/lib/listings";

const base = {
  title: "Rolex Submariner",
  category: "Watches" as const,
  price: 95,
  condition: "Used, excellent" as const,
  size: null,
  details: null,
  shipToZip: "10001",
};

const status = async (id: string) =>
  (await db.select({ s: listing.status }).from(listing).where(eq(listing.id, id)))[0].s;

beforeEach(async () => {
  await db.execute(sql`truncate table "dispute", "payment", "message", "deal", "listing", "user" cascade`);
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    { id: "jordan", name: "Jordan", email: "jordan@example.com", payoutsEnabled: true },
    { id: "sam", name: "Sam", email: "sam@example.com" },
  ]);
});

describe("deals", () => {
  it("the deal's fingerprint changes when the deal or its chat changes, and only then", async () => {
    const l = await createListing("maya", base);
    const dealId = await acceptListing(l, "jordan", "10001");
    const first = await dealPulse(dealId, "maya");
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    // Both sides see the same one, and nothing changing means the same answer again.
    expect(await dealPulse(dealId, "jordan")).toBe(first);
    expect(await dealPulse(dealId, "maya")).toBe(first);
    // Someone outside the deal, or a made-up id, gets nothing.
    expect(await dealPulse(dealId, "sam")).toBeNull();
    expect(await dealPulse("not-a-deal", "maya")).toBeNull();

    await sendMessage(dealId, "jordan", { body: "Still have the box." });
    const afterMessage = await dealPulse(dealId, "maya");
    expect(afterMessage).not.toBe(first);

    await confirmDeal(dealId, "maya");
    const afterConfirm = await dealPulse(dealId, "maya");
    expect(afterConfirm).not.toBe(afterMessage);

    // The seller finishing payout setup changes what the buyer's page says too.
    await db.update(user).set({ payoutsEnabled: false }).where(eq(user.id, "jordan"));
    expect(await dealPulse(dealId, "maya")).not.toBe(afterConfirm);
  });

  it("accepting locks the listing to one seller and opens the chat", async () => {
    const l = await createListing("maya", base);
    const dealId = await acceptListing(l, "jordan", "10001");
    expect(await status(l)).toBe("talking");
    await expect(acceptListing(l, "sam", "10001")).rejects.toThrow(/Another seller/);
    await expect(acceptListing(l, "maya", "10001")).rejects.toThrow(DealError);

    const msgs = await getMessages(dealId);
    expect(msgs[0]).toMatchObject({ senderId: null });
    expect(msgs[0].body).toContain("Jordan accepted Maya's offer of $95");

    expect((await getDealForUser(dealId, "maya"))?.role).toBe("buyer");
    expect((await getDealForUser(dealId, "jordan"))?.role).toBe("seller");
    expect(await getDealForUser(dealId, "sam")).toBeNull();
    expect(await listDealsForUser("jordan")).toHaveLength(1);
  });

  it("two sellers racing to accept: only one wins", async () => {
    const l = await createListing("maya", base);
    const results = await Promise.allSettled([acceptListing(l, "jordan", "10001"), acceptListing(l, "sam", "10001")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("warns both sides once when a chat message points outside Yabe", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "jordan", "10001");
    const warnings = async () => (await getMessages(dealId)).filter((m) => m.body?.startsWith("Reminder from Yabe")).length;
    await sendMessage(dealId, "maya", { body: "Are these a size 10?" });
    expect(await warnings()).toBe(0);
    await sendMessage(dealId, "jordan", { body: "Can you just Venmo me? Cheaper for both of us." });
    expect(await warnings()).toBe(1);
    await sendMessage(dealId, "jordan", { body: "Or text me at 512-555-0142" });
    expect(await warnings()).toBe(1); // once per deal
    // The message itself still goes through.
    expect((await getMessages(dealId)).some((m) => m.body?.includes("512-555-0142"))).toBe(true);
  });

  it("only the buyer and seller can chat or see photos", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "jordan", "10001");
    await sendMessage(dealId, "maya", { body: "Can you send the box?" });
    await sendMessage(dealId, "jordan", { photoKey: "deals/x/a.jpg" });
    await expect(sendMessage(dealId, "sam", { body: "hi" })).rejects.toThrow("Deal not found.");

    const photo = (await getMessages(dealId)).find((m) => m.hasPhoto)!;
    expect(await photoKeyForUser(photo.id, "maya")).toBe("deals/x/a.jpg");
    expect(await photoKeyForUser(photo.id, "sam")).toBeNull();
    expect((await getDealForUser(dealId, "maya"))?.sellerSentPhoto).toBe(true);
  });

  it("both confirming moves the deal to confirmed; undo works before that", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "jordan", "10001");
    expect(await confirmDeal(dealId, "maya")).toEqual({ bothConfirmed: false });
    await undoConfirm(dealId, "maya");
    expect((await getDealForUser(dealId, "maya"))?.buyerConfirmed).toBe(false);

    await confirmDeal(dealId, "maya");
    expect(await confirmDeal(dealId, "jordan")).toEqual({ bothConfirmed: true });
    const d = await getDealForUser(dealId, "maya");
    expect(d?.stage).toBe("confirmed");
    await expect(undoConfirm(dealId, "jordan")).rejects.toThrow(DealError);
    // Until the buyer pays, either side can still back out.
    await backOut(dealId, "jordan");
    expect((await getDealForUser(dealId, "maya"))?.stage).toBe("cancelled");
  });

  it("caps a seller at 10 deals going at once", async () => {
    for (let i = 0; i < 10; i++) await acceptListing(await createListing("maya", base), "jordan", "10001");
    await expect(acceptListing(await createListing("maya", base), "jordan", "10001")).rejects.toThrow(/10 deals/);
  });

  it("the seller must set up payouts before confirming", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "sam", "10001");
    await expect(confirmDeal(dealId, "sam")).rejects.toThrow(/payouts/);
  });

  it("over $500 the seller must send a photo before confirming", async () => {
    const dealId = await acceptListing(await createListing("maya", { ...base, price: 650 }), "jordan", "10001");
    await expect(confirmDeal(dealId, "jordan")).rejects.toThrow(/photo/);
    await sendMessage(dealId, "maya", { photoKey: "deals/x/buyer.jpg" }); // a buyer photo doesn't count
    await expect(confirmDeal(dealId, "jordan")).rejects.toThrow(/photo/);
    await sendMessage(dealId, "jordan", { photoKey: "deals/x/seller.jpg" });
    await expect(confirmDeal(dealId, "jordan")).resolves.toEqual({ bothConfirmed: false });
  });

  it("seller counters; buyer accepting changes the price and resets confirmations", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "jordan", "10001");
    await confirmDeal(dealId, "maya");
    await expect(counterOffer(dealId, "maya", 120_00)).rejects.toThrow(/Only the seller/);
    await counterOffer(dealId, "jordan", 120_00);
    let d = (await getDealForUser(dealId, "maya"))!;
    expect(d).toMatchObject({ counterCents: 120_00, priceCents: 95_00, buyerConfirmed: false });
    await expect(confirmDeal(dealId, "maya")).rejects.toThrow(/counter/);

    await answerCounter(dealId, "maya", true);
    d = (await getDealForUser(dealId, "maya"))!;
    expect(d).toMatchObject({ counterCents: null, priceCents: 120_00 });
    expect((await getMessages(dealId)).at(-1)?.body).toContain("price is now $120");
    await confirmDeal(dealId, "maya");
    expect(await confirmDeal(dealId, "jordan")).toEqual({ bothConfirmed: true });
  });

  it("buyer declining keeps the original price; a counter over $500 brings in the photo rule", async () => {
    const dealId = await acceptListing(await createListing("maya", base), "jordan", "10001");
    await counterOffer(dealId, "jordan", 600_00);
    await answerCounter(dealId, "maya", false);
    expect((await getDealForUser(dealId, "maya"))).toMatchObject({ priceCents: 95_00, counterCents: null });
    await expect(answerCounter(dealId, "maya", true)).rejects.toThrow(/no counter/);

    const before = (await getDealForUser(dealId, "maya"))!.shippingCents;
    await counterOffer(dealId, "jordan", 600_00);
    await answerCounter(dealId, "maya", true);
    expect((await getDealForUser(dealId, "maya"))!.shippingCents).toBe(before + 4_00); // signature fee
    await expect(confirmDeal(dealId, "jordan")).rejects.toThrow(/photo/);
  });

  it("backing out cancels the deal and reopens the listing for other sellers", async () => {
    const l = await createListing("maya", base);
    const dealId = await acceptListing(l, "jordan", "10001");
    await backOut(dealId, "jordan");
    expect(await status(l)).toBe("open");
    expect((await getDealForUser(dealId, "maya"))?.stage).toBe("cancelled");
    await expect(sendMessage(dealId, "maya", { body: "hello?" })).rejects.toThrow(/cancelled/);
    await expect(acceptListing(l, "sam", "10001")).resolves.toBeTypeOf("string");
  });
});
