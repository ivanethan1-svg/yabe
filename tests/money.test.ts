import { describe, expect, it } from "vitest";
import { buyerProtectionFee, buyerTotal, cardFeeEstimate, formatMoney, sellerFaultFee, sellerFee, sellerPayout } from "@/lib/money";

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
    expect(cardFeeEstimate(115_50)).toBe(3_65); // Stripe: 2.9% + 30c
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

  it("never charges a seller at fault less than the deal cost Yabe", () => {
    expect(sellerFaultFee(150_00, 17_73)).toBe(17_73); // label + card fee beat 5% ($7.50)
    expect(sellerFaultFee(100_00, 3_65)).toBe(5_00); // 5% is more
    expect(sellerFaultFee(2_000_00, 40_00)).toBe(40_00); // the $25 cap doesn't stop real costs
  });

  it("formats dollars", () => {
    expect(formatMoney(95_00)).toBe("$95");
    expect(formatMoney(1_234_50)).toBe("$1,234.50");
  });
});

describe("sales tax share", () => {
  it("splits tax in proportion to the pre-tax amount", async () => {
    const { taxShare, withTax } = await import("@/lib/money");
    const p = { totalCents: 115_50 + 9_53, taxCents: 9_53 };
    expect(taxShare(p, 20_00)).toBe(1_65);
    expect(withTax(p, 115_50)).toBe(p.totalCents);
    expect(taxShare({ totalCents: 115_50, taxCents: 0 }, 20_00)).toBe(0);
  });
});
