import { describe, expect, it } from "vitest";
import { buyerProtectionFee, buyerTotal, formatMoney, sellerFaultFee, sellerFee, sellerPayout } from "@/lib/money";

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
    expect(sellerFee(99_99)).toBe(8_00); // 7.9992 -> 8.00
    expect(sellerFee(95_50)).toBe(7_64);
  });

  it("charges sellers at least $3", () => {
    expect(sellerFee(5_00)).toBe(3_00);
    expect(sellerPayout(5_00)).toBe(2_00);
    expect(sellerFee(37_00)).toBe(3_00); // 8% would be $2.96
    expect(sellerFee(38_00)).toBe(3_04); // 8% takes over from $37.50
    expect(sellerFee(2_00)).toBe(2_00); // never more than the price (only after a big partial refund)
    expect(sellerPayout(2_00)).toBe(0);
  });

  it("charges a seller at fault 5%, at most $25", () => {
    expect(sellerFaultFee(100_00)).toBe(5_00);
    expect(sellerFaultFee(5_00)).toBe(25);
    expect(sellerFaultFee(500_00)).toBe(25_00);
    expect(sellerFaultFee(2_000_00)).toBe(25_00);
  });

  it("formats dollars", () => {
    expect(formatMoney(95_00)).toBe("$95");
    expect(formatMoney(1_234_50)).toBe("$1,234.50");
  });
});
