import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { deal, dispute, listing, moneyEntry, payment, reportCase, sellerCharge, staffAction, staffLog, user } from "@/db/schema";
import { buildMemberRows, memberHistory, memberLog, needsWatching } from "@/lib/member-log";
import { CLAWBACK_REASON } from "@/lib/rules";

const at = (iso: string) => new Date(iso);
const joined = at("2026-11-01T00:00:00Z");

describe("members table (pure)", () => {
  const members = ["a", "b", "c"].map((id) => ({ id, name: id, email: `${id}@x.test`, joinedAt: joined, suspendedAt: null }));

  it("sorts by total, then by a column, and leaves clean members at zero", () => {
    const counts = [
      { memberId: "a", kind: "refund_received" as const, n: 1 },
      { memberId: "b", kind: "refund_on_sale" as const, n: 3 },
      { memberId: "b", kind: "reported" as const, n: 1 },
    ];
    const totals = [
      { memberId: "a", total: 1, lastAt: at("2026-12-10T00:00:00Z") },
      { memberId: "b", total: 4, lastAt: at("2026-12-01T00:00:00Z") },
    ];
    expect(buildMemberRows(members, counts, totals).map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(buildMemberRows(members, counts, totals, "refund_received").map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(buildMemberRows(members, counts, totals, "last").map((r) => r.id)).toEqual(["a", "b", "c"]);
    const rows = buildMemberRows(members, counts, totals);
    expect(rows.filter(needsWatching).map((r) => r.id)).toEqual(["b", "a"]);
    expect(rows[2]).toMatchObject({ total: 0, lastAt: null, counts: { refund_received: 0, reported: 0 } });
  });

  it("keeps a suspended member on the watch list even with nothing else", () => {
    const rows = buildMemberRows([{ ...members[0], suspendedAt: joined }], [], []);
    expect(needsWatching(rows[0])).toBe(true);
  });
});

describe("members log (database)", () => {
  let n = 0;
  /** A paid deal between buyer and seller; returns its id. */
  async function paidDeal(buyerId: string, sellerId: string, extra: Partial<typeof deal.$inferInsert> = {}, refundedCents = 0) {
    n++;
    const [l] = await db
      .insert(listing)
      .values({ buyerId, title: `Item ${n}`, category: "Sneakers", priceCents: 100_00, condition: "Used, excellent", shipToZip: "10001" } as typeof listing.$inferInsert)
      .returning({ id: listing.id });
    const [d] = await db
      .insert(deal)
      .values({ listingId: l.id, buyerId, sellerId, priceCents: 100_00, stage: "completed", paidAt: at("2026-12-01T00:00:00Z"), ...extra })
      .returning({ id: deal.id });
    await db.insert(payment).values({
      dealId: d.id,
      checkoutSessionId: `cs_${n}`,
      chargeId: `ch_${n}`,
      itemCents: 100_00,
      shippingCents: 10_00,
      protectionCents: 3_50,
      totalCents: 113_50,
      refundedCents,
      updatedAt: at("2026-12-05T15:00:00Z"),
    });
    return d.id;
  }

  beforeEach(async () => {
    await db.execute(
      sql`truncate table "staff_action", "staff_log", "money_entry", "seller_charge", "report", "report_case", "dispute", "payment", "message", "deal", "listing", "user" cascade`,
    );
    await db.insert(user).values([
      { id: "maya", name: "Maya", email: "maya@example.com", createdAt: joined },
      { id: "jordan", name: "Jordan", email: "jordan@example.com", createdAt: joined },
      { id: "sam", name: "Sam", email: "sam@example.com", createdAt: joined, suspendedAt: at("2026-12-09T00:00:00Z") },
      { id: "lee", name: "Lee", email: "lee@example.com", createdAt: joined },
      { id: "staff", name: "Staff", email: "staff@yabe.test", createdAt: joined },
    ]);
  });

  it("counts refunds, chargebacks, fault and reports for the right member, each deal once", async () => {
    // Deal 1: Maya refunded in two parts on Jordan's sale; Jordan charged a cancellation fee.
    const d1 = await paidDeal("maya", "jordan", {}, 113_50);
    await db.insert(moneyEntry).values([
      { key: "refund:re_1", kind: "refund", dealId: d1, stripeId: "re_1", stripeCents: -50_00, lines: [], memo: "part", occurredAt: at("2026-12-04T15:00:00Z") },
      { key: "refund:re_2", kind: "refund", dealId: d1, stripeId: "re_2", stripeCents: -63_50, lines: [], memo: "rest", occurredAt: at("2026-12-05T15:30:00Z") },
    ]);
    await db.insert(sellerCharge).values({ sellerId: "jordan", dealId: d1, amountCents: 5_00, reason: "Didn't ship in time", createdAt: at("2026-12-05T15:00:00Z") });
    // Deal 2: Maya's bank chargeback on Jordan's sale, lost and taken back (a clawback is not a second "at fault").
    const d2 = await paidDeal("maya", "jordan", { chargeback: "lost", chargebackOpenedAt: at("2026-12-07T00:00:00Z") });
    await db.insert(sellerCharge).values({ sellerId: "jordan", dealId: d2, amountCents: 90_00, reason: CLAWBACK_REASON });
    // Deal 3: Maya's problem report turned down. Deal 4: Maya found at fault on a return.
    const d3 = await paidDeal("maya", "lee");
    await db.insert(dispute).values({ dealId: d3, openedById: "maya", reason: "Not as described", status: "resolved", decision: "seller", resolvedAt: at("2026-12-08T00:00:00Z") });
    const d4 = await paidDeal("maya", "lee", {}, 100_00);
    await db.insert(dispute).values({ dealId: d4, openedById: "maya", reason: "Changed my mind", status: "resolved", decision: "return", fault: "buyer", resolvedAt: at("2026-12-09T00:00:00Z") });
    // Lee was reported twice (one upheld); an AI screening case is not a member's report.
    const [upheld] = await db
      .insert(reportCase)
      .values([
        { targetType: "member", targetId: "lee", subjectUserId: "lee", source: "report", status: "actioned", decision: "warned", decidedAt: at("2026-12-10T00:00:00Z") },
        { targetType: "member", targetId: "lee", subjectUserId: "lee", source: "report", status: "dismissed", decision: "dismissed" },
        { targetType: "member", targetId: "lee", subjectUserId: "lee", source: "screening", status: "dismissed" },
      ])
      .returning({ id: reportCase.id });
    await db.insert(staffLog).values({ staffId: "staff", action: "case_warned", detail: "Asked for payment outside Yabe", memberId: "lee", caseId: upheld.id });
    await db.insert(staffAction).values({ staffId: "staff", action: "Suspended a member", targetType: "member", targetId: "sam" });

    const rows = await memberLog();
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.maya.counts).toEqual({
      refund_received: 2, refund_on_sale: 0, chargeback_filed: 1, chargeback_on_sale: 0, at_fault: 1, report_turned_down: 1, reported: 0, report_upheld: 0,
    });
    expect(by.maya.total).toBe(4); // four deals, though deal 4 shows in two columns
    expect(by.maya.lastAt).toEqual(at("2026-12-09T00:00:00Z"));
    expect(by.jordan.counts).toMatchObject({ refund_on_sale: 1, chargeback_on_sale: 1, at_fault: 1 });
    expect(by.jordan.total).toBe(2);
    // Lee: one refund on a sale and one upheld report. The dismissed report is not held against them.
    expect(by.lee.counts).toMatchObject({ refund_on_sale: 1, reported: 1, report_upheld: 1, at_fault: 0 });
    expect(by.lee.total).toBe(2);
    expect(by.staff.total).toBe(0);
    expect(rows[0].id).toBe("maya");
    expect(rows.filter(needsWatching).map((r) => r.id).sort()).toEqual(["jordan", "lee", "maya", "sam"]);

    // Histories: newest first, each refund with its amount, staff steps included.
    const maya = await memberHistory("maya");
    expect(maya.map((e) => e.text)).toEqual([
      "Found at fault as the buyer when a deal was refunded",
      "Reported a problem with a deal; staff turned it down and paid the seller",
      "Disputed the charge with their bank (Yabe lost)",
      "Got $63.50 back as the buyer",
      "Got money back as the buyer", // deal 4: no books line, so shown from the payment
      "Got $50 back as the buyer",
      "Joined Yabe",
    ]);
    expect(maya[3]).toMatchObject({ at: at("2026-12-05T15:30:00Z"), href: `/admin/deals/${d1}`, tag: "Refund", mark: true });

    const jordan = (await memberHistory("jordan")).map((e) => e.text);
    expect(jordan).toContain("Found at fault as the seller: $5 cancellation fee");
    expect(jordan).toContain("Payout of $90 taken back after a lost chargeback");
    expect(jordan).toContain("Their buyer disputed the charge with the bank (Yabe lost)");
    expect(jordan).toContain("Their buyer got $50 back");

    // The clawback explains the chargeback; it isn't a second mark.
    const jordanAll = await memberHistory("jordan");
    expect(jordanAll.find((e) => e.text.startsWith("Payout of"))).toMatchObject({ tag: "Chargeback", mark: false });
    expect(jordanAll.filter((e) => e.mark).length).toBe(4); // two refund lines, one fee, one chargeback

    const lee = await memberHistory("lee");
    expect(lee.filter((e) => e.tag === "Report").map((e) => [e.text, e.mark]).sort()).toEqual([
      ["Reported by another member", true],
      ["Reported by another member; dismissed, so it doesn't count", false],
    ]);
    expect(lee.find((e) => e.tag === "Staff")).toMatchObject({
      text: "Report about them decided: member warned",
      note: "Asked for payment outside Yabe · by Staff",
      href: `/admin/reports/${upheld.id}`,
      mark: false,
    });

    expect((await memberHistory("sam")).map((e) => e.text)).toEqual(["Account suspended", "Joined Yabe"]);
    expect(await memberHistory("nobody")).toEqual([]);
  });
});
