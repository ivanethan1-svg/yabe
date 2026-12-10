import { describe, expect, it } from "vitest";
import { buyerProtectionFee, buyerTotal, cardFeeEstimate, formatMoney, sellerFee, sellerPayout } from "@/lib/money";

describe("money", () => {
  it("matches the spec's $100 example", () => {
    // $100 item, $12 shipping: buyer pays $115.50 (3% + 50c protection), seller gets $92.
    expect(buyerTotal(100_00, 12_00)).toBe(115_50);
    expect(sellerPayout(100_00)).toBe(92_00);
    expect(sellerFee(100_00)).toBe(8_00);
    expect(buyerProtectionFee(100_00)).toBe(3_50);
  });

  it("rounds fees to the nearest cent", () => {
    expect(buyerProtectionFee(95_50)).toBe(337); // 2.865 -> 2.87, + 50c
    expect(sellerFee(95_50)).toBe(7_64);
    expect(sellerPayout(95_50) + sellerFee(95_50)).toBe(95_50);
    expect(cardFeeEstimate(115_50)).toBe(3_65); // 2.9% + 30c
  });

  it("charges sellers at least $2, but never more than the price", () => {
    expect(sellerFee(25_00)).toBe(2_00); // 8% would be $2
    expect(sellerFee(10_00)).toBe(2_00); // 8% would be 80c
    expect(sellerPayout(10_00)).toBe(8_00);
    expect(sellerFee(1_50)).toBe(1_50); // a tiny partial-refund remainder: nothing is left, never less than nothing
    expect(sellerPayout(1_50)).toBe(0);
    expect(sellerFee(0)).toBe(0);
  });

  it("formats dollars", () => {
    expect(formatMoney(95_00)).toBe("$95");
    expect(formatMoney(1_234_50)).toBe("$1,234.50");
  });
});
