import { describe, expect, it } from "vitest";
import { isLocal, shippingQuoteCents, zipRegion } from "@/lib/shipping-quote";

describe("shipping quote", () => {
  it("prices by item and distance", () => {
    expect(shippingQuoteCents("Sneakers", "60614", "60201")).toBe(12_00); // same region
    expect(shippingQuoteCents("Sneakers", "90001", "10001")).toBe(21_00); // LA to NYC: +75%
    expect(shippingQuoteCents("Trading cards", "98101", "75201")).toBe(6_25); // 1 region: +25%
  });

  it("is free for furniture pickup", () => {
    expect(shippingQuoteCents("Furniture", "90001", "10001")).toBe(0);
  });

  it("maps ZIPs to regions and checks for local pickup", () => {
    expect([zipRegion("02134"), zipRegion("33101"), zipRegion("60614"), zipRegion("94110")]).toEqual([3, 2, 1, 0]);
    expect(isLocal("60614", "60657")).toBe(true);
    expect(isLocal("60614", "61801")).toBe(false);
  });
});
