import { describe, expect, it } from "vitest";
import {
  canAccept,
  canBackOut,
  canConfirm,
  canUndoConfirm,
  completesConfirm,
  currentStep,
  stepsFor,
  type DealFacts,
} from "@/lib/deal-rules";

const talking: DealFacts = {
  stage: "talking",
  priceCents: 95_00,
  buyerConfirmed: false,
  sellerConfirmed: false,
  sellerSentPhoto: false,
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

  it("blocks double confirms and confirms after the talking stage", () => {
    expect(canConfirm({ ...talking, buyerConfirmed: true }, "buyer").ok).toBe(false);
    expect(canConfirm({ ...talking, stage: "confirmed" }, "seller").ok).toBe(false);
  });

  it("knows when the second confirm completes the deal", () => {
    expect(completesConfirm(talking, "buyer")).toBe(false);
    expect(completesConfirm({ ...talking, sellerConfirmed: true }, "buyer")).toBe(true);
    expect(completesConfirm({ ...talking, buyerConfirmed: true }, "seller")).toBe(true);
  });

  it("allows undo and backing out only before both confirm", () => {
    expect(canUndoConfirm(talking, "buyer").ok).toBe(false);
    expect(canUndoConfirm({ ...talking, buyerConfirmed: true }, "buyer").ok).toBe(true);
    expect(canBackOut(talking).ok).toBe(true);
    expect(canBackOut({ ...talking, stage: "confirmed" }).ok).toBe(false);
  });

  it("builds the step tracker", () => {
    expect(stepsFor(95_00, "Sneakers")[2].title).toBe("Seller ships");
    expect(stepsFor(95_00, "Furniture")[2].title).toBe("Local pickup");
    expect(stepsFor(650_00, "Watches")[2].detail).toContain("signature");
    expect(currentStep(talking)).toBe(0);
    expect(currentStep({ ...talking, sellerConfirmed: true })).toBe(1);
    expect(currentStep({ ...talking, stage: "confirmed" })).toBe(2);
    expect(currentStep({ ...talking, stage: "cancelled" })).toBe(-1);
  });
});
