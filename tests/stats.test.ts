import { describe, expect, it } from "vitest";
import { change, isRate, median, MIN_FOR_RATE, share } from "@/lib/stats";

describe("shares staff can trust", () => {
  it("shows a dash with nothing to divide by", () => {
    expect(share(0, 0)).toBe("–");
  });

  it("shows the plain count while the group is too small for a percentage", () => {
    expect(share(2, 8)).toBe("2 of 8");
    expect(share(1, 1)).toBe("1 of 1");
    expect(share(0, MIN_FOR_RATE - 1)).toBe(`0 of ${MIN_FOR_RATE - 1}`);
    expect(isRate(MIN_FOR_RATE - 1)).toBe(false);
  });

  it("shows whole percents from 20, and a decimal from 200", () => {
    expect(isRate(MIN_FOR_RATE)).toBe(true);
    expect(share(5, 20)).toBe("25%");
    expect(share(1, 30)).toBe("3%");
    expect(share(7, 200)).toBe("3.5%");
    expect(share(1, 300)).toBe("0.3%");
  });
});

describe("change against the period before", () => {
  it("shows a dash when nothing happened in either period", () => {
    expect(change(0, 0)).toBe("–");
  });

  it("shows the plain difference from a small base, without a percentage", () => {
    expect(change(3, 1)).toBe("+2");
    expect(change(4, 0)).toBe("+4");
    expect(change(2, 5)).toBe("−3");
    expect(change(5, 5)).toBe("same");
  });

  it("adds a percentage once the earlier number is 10 or more", () => {
    expect(change(15, 12)).toBe("+3 (+25%)");
    expect(change(10, 20)).toBe("−10 (−50%)");
  });

  it("formats money differences", () => {
    expect(change(150_00, 100_00, (c) => `$${(c / 100).toFixed(2)}`)).toBe("+$50.00 (+50%)");
  });
});

describe("median", () => {
  it("takes the middle, or the mean of the two middles", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 9])).toBe(5);
    expect(median([1, 2, 3, 10])).toBe(3);
  });
});
