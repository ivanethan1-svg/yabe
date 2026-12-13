import { describe, expect, it } from "vitest";
import {
  canAccept,
  canBackOut,
  canConfirm,
  canInspectReturn,
  returnRefundDue,
  sellerChargeStale,
  canUndoConfirm,
  completesConfirm,
  currentStep,
  stepsReached,
  stepsFor,
  type DealFacts,
} from "@/lib/deal-rules";

const talking: DealFacts = {
  stage: "talking",
  priceCents: 95_00,
  buyerConfirmed: false,
  sellerConfirmed: false,
  sellerSentPhoto: false,
  sellerPayoutsReady: true,
  category: "Sneakers",
  paidAt: null,
  deliveredAt: null,
  counterCents: null,
};

describe("deal rules", () => {
  it("lets a seller accept only someone else's open listing", () => {
    expect(canAccept({ status: "open", buyerId: "maya" }, "jordan").ok).toBe(true);
    expect(canAccept({ status: "open", buyerId: "maya" }, "maya").ok).toBe(false);
    expect(canAccept({ status: "talking", buyerId: "maya" }, "jordan")).toMatchObject({ reason: expect.stringContaining("Another seller") });
    expect(canAccept({ status: "closed", buyerId: "maya" }, "jordan").ok).toBe(false);
  });

  it("requires a seller photo before confirming over $500", () => {
    const big = { ...talking, priceCents: 650_00 };
    expect(canConfirm(big, "seller")).toMatchObject({ ok: false, reason: expect.stringContaining("photo") });
    expect(canConfirm({ ...big, sellerSentPhoto: true }, "seller").ok).toBe(true);
    expect(canConfirm(big, "buyer").ok).toBe(true);
    // Exactly $500 is not "over $500".
    expect(canConfirm({ ...talking, priceCents: 500_00 }, "seller").ok).toBe(true);
  });

  it("won't confirm a price under the $5 floor (old listings): counter first", () => {
    expect(canConfirm({ ...talking, priceCents: 4_00 }, "buyer")).toMatchObject({ ok: false, reason: expect.stringContaining("$5") });
    expect(canConfirm({ ...talking, priceCents: 5_00 }, "buyer").ok).toBe(true);
  });

  it("blocks double confirms and confirms after the talking stage", () => {
    expect(canConfirm({ ...talking, buyerConfirmed: true }, "buyer").ok).toBe(false);
    expect(canConfirm({ ...talking, stage: "confirmed" }, "seller").ok).toBe(false);
  });

  it("knows when the second confirm completes the deal", () => {
    expect(completesConfirm(talking, "buyer")).toBe(false);
    expect(completesConfirm({ ...talking, sellerConfirmed: true }, "buyer")).toBe(true);
    expect(completesConfirm({ ...talking, buyerConfirmed: true }, "seller")).toBe(true);
  });

  it("allows undo before both confirm, and backing out until the buyer pays", () => {
    expect(canUndoConfirm(talking, "buyer").ok).toBe(false);
    expect(canUndoConfirm({ ...talking, buyerConfirmed: true }, "buyer").ok).toBe(true);
    expect(canBackOut(talking).ok).toBe(true);
    expect(canBackOut({ ...talking, stage: "confirmed" }).ok).toBe(true);
    expect(canBackOut({ ...talking, stage: "paid" }).ok).toBe(false);
  });

  it("builds the step tracker", () => {
    expect(stepsFor(95_00, "Sneakers")[2].title).toBe("Seller ships");
    expect(stepsFor(95_00, "Furniture")[2].title).toBe("Local pickup");
    expect(stepsFor(650_00, "Watches")[2].detail).toContain("signature");
    expect(stepsFor(95_00, "Sneakers", 0)[4].detail).toMatch(/^7 days after delivery \(new seller\)/);
    expect(stepsFor(95_00, "Sneakers", 3)[4].detail).toBe("When the buyer OKs it, or 3 days after delivery");
    expect(currentStep(talking)).toBe(0);
    expect(currentStep({ ...talking, sellerConfirmed: true })).toBe(1);
    expect(currentStep({ ...talking, stage: "confirmed" })).toBe(2);
    expect(currentStep({ ...talking, stage: "cancelled" })).toBe(-1);
    const ended = { buyerConfirmed: true, sellerConfirmed: true, paidAt: null, shippedAt: null, deliveredAt: null };
    expect(stepsReached({ ...ended, sellerConfirmed: false })).toBe(1);
    expect(stepsReached(ended)).toBe(2);
    expect(stepsReached({ ...ended, paidAt: new Date(), shippedAt: new Date() })).toBe(3);
    expect(stepsReached({ ...ended, paidAt: new Date(), shippedAt: new Date(), deliveredAt: new Date() })).toBe(4);
  });
});

describe("deadlines", () => {
  it("counts business days for the ship deadline", async () => {
    const { addBusinessDays } = await import("@/lib/deal-rules");
    // Thursday Dec 10 2026 + 3 business days = Tuesday Dec 15.
    expect(addBusinessDays(new Date("2026-12-10T12:00:00Z"), 3).toISOString().slice(0, 10)).toBe("2026-12-15");
  });

  it("closes the problem window 3 days after delivery", async () => {
    const { canReportProblem, autoReleaseDue } = await import("@/lib/deal-rules");
    const deliveredAt = new Date("2026-12-10T12:00:00Z");
    const d = { ...talking, stage: "delivered" as const, deliveredAt };
    expect(canReportProblem(d, "buyer", new Date("2026-12-13T11:00:00Z")).ok).toBe(true);
    expect(canReportProblem(d, "buyer", new Date("2026-12-13T13:00:00Z")).ok).toBe(false);
    expect(autoReleaseDue(d, 3, new Date("2026-12-13T13:00:00Z"))).toBe(true);
  });

  it("a new seller's payout waits 7 days, though the problem window stays 3", async () => {
    const { canReportProblem, autoReleaseDue, payoutDueAt } = await import("@/lib/deal-rules");
    const deliveredAt = new Date("2026-12-10T12:00:00Z");
    const d = { ...talking, stage: "delivered" as const, deliveredAt };
    expect(canReportProblem(d, "buyer", new Date("2026-12-13T13:00:00Z")).ok).toBe(false);
    expect(autoReleaseDue(d, 0, new Date("2026-12-13T13:00:00Z"))).toBe(false);
    expect(autoReleaseDue(d, 2, new Date("2026-12-17T13:00:00Z"))).toBe(true);
    expect(payoutDueAt(deliveredAt, 0).toISOString()).toBe("2026-12-17T12:00:00.000Z");
    expect(payoutDueAt(deliveredAt, 3).toISOString()).toBe("2026-12-13T12:00:00.000Z");
  });

  it("no problem can be reported once the buyer confirmed it's as described", async () => {
    const { canReportProblem, canReleaseByBuyer } = await import("@/lib/deal-rules");
    const d = { ...talking, stage: "delivered" as const, deliveredAt: new Date(), receiptConfirmed: true };
    expect(canReportProblem(d, "buyer").ok).toBe(false);
    expect(canReleaseByBuyer(d, "buyer").ok).toBe(false);
  });
});

describe("counter-offers", () => {
  it("only the seller counters, in whole dollars, while chatting", async () => {
    const { canCounter, canAnswerCounter, canConfirm } = await import("@/lib/deal-rules");
    expect(canCounter(talking, "seller", 110_00).ok).toBe(true);
    expect(canCounter(talking, "buyer", 110_00).ok).toBe(false);
    expect(canCounter(talking, "seller", 110_50).ok).toBe(false);
    expect(canCounter(talking, "seller", 95_00).ok).toBe(false); // same price
    expect(canCounter(talking, "seller", 10_000_00).ok).toBe(true); // the cap
    expect(canCounter(talking, "seller", 10_001_00).ok).toBe(false); // over the cap
    expect(canCounter({ ...talking, stage: "confirmed" }, "seller", 110_00).ok).toBe(false);
    const pending = { ...talking, counterCents: 110_00 };
    expect(canAnswerCounter(pending, "buyer").ok).toBe(true);
    expect(canAnswerCounter(pending, "seller").ok).toBe(false);
    expect(canAnswerCounter(talking, "buyer").ok).toBe(false);
    expect(canConfirm(pending, "buyer")).toMatchObject({ ok: false, reason: expect.stringContaining("counter") });
  });
});

describe("returns the seller checks", () => {
  const t0 = new Date("2026-12-01T12:00:00Z");
  const day = 86_400_000;
  it("refunds 2 days after the return is delivered", () => {
    expect(returnRefundDue({ stage: "returning", returnDeliveredAt: null }, new Date(t0.getTime() + 5 * day))).toBe(false);
    expect(returnRefundDue({ stage: "returning", returnDeliveredAt: t0 }, new Date(t0.getTime() + 1.5 * day))).toBe(false);
    expect(returnRefundDue({ stage: "returning", returnDeliveredAt: t0 }, new Date(t0.getTime() + 2.5 * day))).toBe(true);
    expect(returnRefundDue({ stage: "disputed", returnDeliveredAt: t0 }, new Date(t0.getTime() + 2.5 * day))).toBe(false);
  });
  it("only the seller checks it, once it's back", () => {
    expect(canInspectReturn({ stage: "returning", returnDeliveredAt: t0 }, "seller").ok).toBe(true);
    expect(canInspectReturn({ stage: "returning", returnDeliveredAt: t0 }, "buyer").ok).toBe(false);
    expect(canInspectReturn({ stage: "returning", returnDeliveredAt: null }, "seller").ok).toBe(false);
  });
});

describe("old seller fees", () => {
  const t0 = new Date("2026-12-01T12:00:00Z");
  const at = (days: number) => new Date(t0.getTime() + days * 86_400_000);
  it("are stale after 14 days, unless settled or waived", () => {
    const c = { createdAt: t0, settledAt: null, waivedAt: null };
    expect(sellerChargeStale(c, at(13))).toBe(false);
    expect(sellerChargeStale(c, at(15))).toBe(true);
    expect(sellerChargeStale({ ...c, settledAt: at(1) }, at(15))).toBe(false);
    expect(sellerChargeStale({ ...c, waivedAt: at(1) }, at(15))).toBe(false);
  });
});

describe("spotting talk of paying or meeting outside Yabe", () => {
  it("catches payment apps, phone numbers and emails", async () => {
    const { mentionsOffPlatform } = await import("@/lib/rules");
    for (const t of ["venmo me", "I take Zelle", "cashapp works", "Cash App?", "call (512) 555-0142", "5125550142", "+1 512.555.0142", "email me at jo@example.com", "whatsapp?"]) {
      expect(mentionsOffPlatform(t), t).toBe(true);
    }
  });
  it("leaves ordinary deal talk alone", async () => {
    const { mentionsOffPlatform } = await import("@/lib/rules");
    for (const t of ["Size 10.5, worn twice", "Tracking 9400111899223033005282", "ZIP 78701-1234", "Model 555088-134 from 2019", "I'll pay today", "$1,250 is my best price"]) {
      expect(mentionsOffPlatform(t), t).toBe(false);
    }
  });
});
