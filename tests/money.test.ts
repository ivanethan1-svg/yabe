import { describe, expect, it } from "vitest";
import { buyerProtectionFee, buyerTotal, formatMoney, sellerFee, sellerPayout } from "@/lib/money";

describe("money", () => {
  it("matches the spec's $100 example", () => {
    // $100 item, $12 shipping: buyer pays $115, seller gets $92.
    expect(buyerTotal(100_00, 12_00)).toBe(115_00);
    expect(sellerPayout(100_00)).toBe(92_00);
    expect(sellerFee(100_00)).toBe(8_00);
    expect(buyerProtectionFee(100_00)).toBe(3_00);
  });

  it("rounds fees to the nearest cent", () => {
    expect(buyerProtectionFee(95_50)).toBe(287); // 2.865 -> 2.87
    expect(sellerFee(1_99)).toBe(16); // 15.92 -> 16
    expect(sellerPayout(1_99) + sellerFee(1_99)).toBe(1_99);
  });

  it("formats dollars", () => {
    expect(formatMoney(95_00)).toBe("$95");
    expect(formatMoney(1_234_50)).toBe("$1,234.50");
  });
});
