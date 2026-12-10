import { describe, expect, it } from "vitest";
import { cushionedCents, isLocal, requoteForPrice, shippingQuoteCents, zipRegion } from "@/lib/shipping-quote";

describe("shipping quote", () => {
  it("prices by item and distance", () => {
    expect(shippingQuoteCents("Sneakers", "60614", "60201", 100_00)).toBe(12_00); // same region
    expect(shippingQuoteCents("Sneakers", "90001", "10001", 100_00)).toBe(21_00); // LA to NYC: +75%
    expect(shippingQuoteCents("Trading cards", "98101", "75201", 100_00)).toBe(6_25); // 1 region: +25%
  });

  it("adds the $4 signature fee over $500 only", () => {
    expect(shippingQuoteCents("Sneakers", "60614", "60201", 500_00)).toBe(12_00); // exactly $500: no signature
    expect(shippingQuoteCents("Sneakers", "60614", "60201", 501_00)).toBe(16_00);
  });

  it("requotes when an accepted counter crosses $500", () => {
    expect(requoteForPrice(12_00, 450_00, 600_00)).toBe(16_00);
    expect(requoteForPrice(16_00, 600_00, 450_00)).toBe(12_00);
    expect(requoteForPrice(16_00, 600_00, 700_00)).toBe(16_00);
    expect(requoteForPrice(0, 450_00, 600_00)).toBe(0); // pickup
  });

  it("is free for furniture pickup", () => {
    expect(shippingQuoteCents("Furniture", "90001", "10001", 1_200_00)).toBe(0);
  });

  it("maps ZIPs to regions and checks for local pickup", () => {
    expect([zipRegion("02134"), zipRegion("33101"), zipRegion("60614"), zipRegion("94110")]).toEqual([3, 2, 1, 0]);
    expect(isLocal("60614", "60657")).toBe(true);
    expect(isLocal("60614", "61801")).toBe(false);
  });

  it("adds Yabe's 5% cushion to a live rate, rounded up to the quarter", () => {
    expect(cushionedCents(10_00)).toBe(10_50);
    expect(cushionedCents(13_96)).toBe(14_75);
    expect(cushionedCents(7_73)).toBe(8_25);
  });
});
