import { describe, expect, it } from "vitest";
import {
  BOX_EXTRA_COVERED_CENTS,
  isScanned,
  labelBudgetCents,
  noScanCancelAt,
  noScanCancelDue,
  noScanReminderDue,
  sameParcel,
  shippoFileType,
} from "@/lib/label-rules";
import { autoRefundDeadline } from "@/lib/deal-rules";

const DAY = 24 * 60 * 60 * 1000;
// A Monday, so business days are easy to count.
const paidAt = new Date("2026-12-07T15:00:00Z");
const at = (days: number) => new Date(paidAt.getTime() + days * DAY);

describe("label rules", () => {
  it("prints the way the seller chose", () => {
    expect(shippoFileType("paper")).toBe("PDF");
    expect(shippoFileType("label_printer")).toBe("PDF_4x6");
    expect(shippoFileType("qr")).toBe("PNG");
  });

  it("Yabe's own box guess has no limit; a changed box gets $10 of slack", () => {
    expect(labelBudgetCents(12_00, false)).toBe(Infinity);
    expect(labelBudgetCents(12_00, true)).toBe(12_00 + BOX_EXTRA_COVERED_CENTS);
    expect(sameParcel({ lb: 4, inches: [14, 10, 6] }, { lb: 4, inches: [14, 10, 6] })).toBe(true);
    expect(sameParcel({ lb: 4, inches: [14, 10, 6] }, { lb: 5, inches: [14, 10, 6] })).toBe(false);
  });

  it("only real carrier movement counts as scanned", () => {
    for (const s of [null, undefined, "UNKNOWN", "PRE_TRANSIT"]) expect(isScanned(s)).toBe(false);
    for (const s of ["TRANSIT", "DELIVERED", "RETURNED", "FAILURE"]) expect(isScanned(s)).toBe(true);
  });

  it("reminds after the ship-by date, then cancels on the unshipped-refund day, a day after the reminder at the earliest", () => {
    const base = { paidAt, labelAt: at(1), trackingStatus: "PRE_TRANSIT", remindedAt: null };
    expect(noScanReminderDue(base, at(2))).toBe(false); // ship-by is Thursday
    expect(noScanReminderDue(base, at(3.5))).toBe(true);
    expect(noScanReminderDue({ ...base, trackingStatus: "TRANSIT" }, at(3.5))).toBe(false);
    expect(noScanCancelDue(base, at(30))).toBe(false); // never without a reminder
    const reminded = { ...base, remindedAt: at(3.5) };
    expect(noScanCancelAt(base)).toEqual(autoRefundDeadline(paidAt));
    expect(noScanCancelDue(reminded, at(4))).toBe(false);
    expect(noScanCancelDue(reminded, new Date(autoRefundDeadline(paidAt).getTime() + 1))).toBe(true);
    expect(noScanCancelDue({ ...reminded, trackingStatus: "TRANSIT" }, at(30))).toBe(false);
  });

  it("a label made late still gets two days before a no-scan cancel", () => {
    const late = { paidAt, labelAt: at(6.9) };
    expect(noScanCancelAt(late)).toEqual(at(8.9));
  });
});

describe("USPS box size", () => {
  it("measures length plus girth from the longest side", async () => {
    const { lengthPlusGirth } = await import("@/lib/label-rules");
    expect(lengthPlusGirth([14, 10, 6])).toBe(14 + 2 * 16);
    expect(lengthPlusGirth([6, 30, 10])).toBe(30 + 2 * 16);
    expect(lengthPlusGirth([30, 30, 30])).toBeGreaterThan(130);
  });
});
