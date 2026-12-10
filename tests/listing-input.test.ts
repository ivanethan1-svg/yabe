import { describe, expect, it } from "vitest";
import { parseListingForm } from "@/lib/listing-input";

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const good = {
  title: "Nike Dunk Low Panda",
  category: "Sneakers",
  price: "95",
  condition: "Used, good",
  size: "US 9",
  details: "",
  shipToZip: "60614",
};

describe("parseListingForm", () => {
  it("accepts a valid listing and tidies optional fields", () => {
    const r = parseListingForm(form(good));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.price).toBe(95);
      expect(r.data.details).toBeNull();
      expect(r.data.size).toBe("US 9");
    }
  });

  it.each([
    ["title", "ab", "at least 3"],
    ["category", "Guns", "category"],
    ["price", "", "Enter a price"],
    ["price", "abc", "Enter a price"],
    ["price", "0", "at least $5"],
    ["price", "4", "at least $5"],
    ["price", "12.50", "whole-dollar"],
    ["price", "10001", "at most $10,000"],
    ["condition", "Broken", "condition"],
    ["shipToZip", "6061", "ZIP"],
  ])("rejects a bad %s (%s)", (field, value, message) => {
    const r = parseListingForm(form({ ...good, [field]: value }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[field as keyof typeof r.errors]).toContain(message);
  });
  it("accepts the $10,000 cap exactly", () => {
    expect(parseListingForm(form({ ...good, price: "10000" })).ok).toBe(true);
  });
});
