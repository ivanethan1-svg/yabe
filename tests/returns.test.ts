import { describe, expect, it } from "vitest";
import { chargebackMoney, keptAtClose, rate, repeatOffenders, summarizeChargebacks, summarizeCosts, summarizeReturns } from "@/lib/returns";

const now = new Date("2026-12-12T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("returns numbers", () => {
  it("counts deals paid in the window by how their problem ended", () => {
    const deals = [
      { id: "1", paidAt: daysAgo(1), outcome: null, fault: null },
      { id: "2", paidAt: daysAgo(5), outcome: "return" as const, fault: "buyer" as const },
      { id: "3", paidAt: daysAgo(10), outcome: "buyer" as const, fault: "seller" as const },
      { id: "4", paidAt: daysAgo(12), outcome: "partial" as const, fault: null },
      { id: "5", paidAt: daysAgo(20), outcome: "seller" as const, fault: null },
      { id: "6", paidAt: daysAgo(25), outcome: "open" as const, fault: null },
      { id: "7", paidAt: daysAgo(60), outcome: "buyer" as const, fault: "none" as const },
      { id: "8", paidAt: daysAgo(120), outcome: "buyer" as const, fault: "none" as const },
    ];
    expect(summarizeReturns(deals, 30, now)).toEqual({
      days: 30, paid: 6, reported: 5, stillOpen: 1, sellerPaid: 1, partial: 1, refunded: 1, returned: 1, moneyBack: 3,
      fault: { buyer: 1, seller: 1, none: 0, unset: 1 },
    });
    const r90 = summarizeReturns(deals, 90, now);
    expect(r90).toMatchObject({ paid: 7, moneyBack: 4, fault: { buyer: 1, seller: 1, none: 1, unset: 1 } });
  });

  it("shows rates to one decimal, and a dash with nothing to divide by", () => {
    expect(rate(1, 3)).toBe("33.3%");
    expect(rate(0, 0)).toBe("–");
  });

  it("adds up what refunds cost Yabe", () => {
    const s = summarizeCosts([
      { labelCents: 8_40 + 7_50, cardFeeCents: 3_65, cardFeeEstimated: false, keptCents: 0, collectedCents: 19_55 },
      { labelCents: 8_40, cardFeeCents: 3_65, cardFeeEstimated: true, keptCents: 18_25, collectedCents: 0 },
    ]);
    expect(s).toEqual({ deals: 2, labelCents: 24_30, cardFeeCents: 7_30, estimatedFees: 1, keptCents: 18_25, collectedCents: 19_55, netCents: -6_20 });
  });

  it("reads what Yabe kept from a deal's close entry", () => {
    expect(
      keptAtClose([
        { account: "Deals in progress", debit: 18_25, credit: 0 },
        { account: "Buyer protection fees", debit: 0, credit: 3_50 },
        { account: "Shipping charged", debit: 0, credit: 14_75 },
      ]),
    ).toBe(18_25);
  });
});

describe("chargeback numbers", () => {
  it("counts by status within the window", () => {
    const rows = [
      { id: "a", openedAt: daysAgo(3), status: "open" as const, outcome: null, amountCents: 100_00 },
      { id: "b", openedAt: daysAgo(40), status: "lost" as const, outcome: "absorbed", amountCents: 50_00 },
      { id: "c", openedAt: daysAgo(80), status: "won" as const, outcome: null, amountCents: 20_00 },
    ];
    expect(summarizeChargebacks(rows, 30, now)).toEqual({ days: 30, opened: 1, open: 1, won: 0, lost: 0, disputedCents: 100_00 });
    expect(summarizeChargebacks(rows, 90, now)).toEqual({ days: 90, opened: 3, open: 1, won: 1, lost: 1, disputedCents: 170_00 });
  });

  it("works out the money lost from the books", () => {
    const lines = (account: string, debit: number) =>
      debit >= 0 ? { account, debit, credit: 0 } : { account, debit: 0, credit: -debit };
    const money = chargebackMoney([
      // Bank takes $118.25 plus Stripe's $15 fee.
      { kind: "chargeback", lines: [lines("Stripe balance", -133_25), lines("Refunds and losses", 118_25), lines("Payment processing", 15_00)] },
      // A different one was won: the money comes back.
      { kind: "chargeback", lines: [lines("Stripe balance", -35_00), lines("Refunds and losses", 20_00), lines("Payment processing", 15_00)] },
      { kind: "chargeback_won", lines: [lines("Stripe balance", 20_00), lines("Refunds and losses", -20_00)] },
      // $92 taken back from the seller.
      { kind: "seller_clawback", lines: [lines("Stripe balance", 92_00), lines("Refunds and losses", -92_00)] },
    ]);
    expect(money).toEqual({ takenCents: 118_25, feeCents: 30_00, recoveredCents: 92_00, netLossCents: 56_25 });
  });
});

describe("repeat members", () => {
  it("lists members with 2 or more incidents, most first", () => {
    const list = repeatOffenders([
      { memberId: "maya", kind: "chargeback_filed" },
      { memberId: "maya", kind: "report_turned_down" },
      { memberId: "maya", kind: "buyer_at_fault" },
      { memberId: "jordan", kind: "seller_at_fault" },
      { memberId: "jordan", kind: "seller_at_fault" },
      { memberId: "ava", kind: "chargeback_on_sale" },
    ]);
    expect(list).toEqual([
      { memberId: "maya", total: 3, counts: { chargeback_filed: 1, report_turned_down: 1, buyer_at_fault: 1 } },
      { memberId: "jordan", total: 2, counts: { seller_at_fault: 2 } },
    ]);
  });
});
