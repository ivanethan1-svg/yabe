import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { formatMoney } from "@/lib/money";
import { INCIDENT_LABEL, REPEAT_THRESHOLD, rate, returnMetrics, type Fault, type Incident, type Outcome } from "@/lib/returns";

export const metadata = { title: "Staff: returns & chargebacks" };

const TZ = "America/Chicago";
const day = (d: Date | null) => (d ? d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" }) : "–");
/** Signed money: a loss shows as is, a gain with a minus sign. */
const m = (cents: number) => (cents < 0 ? `−${formatMoney(-cents)}` : formatMoney(Math.abs(cents)));

const OUTCOME: Record<Exclude<Outcome, "open" | "seller">, string> = {
  return: "Returned by mail",
  buyer: "Full refund, kept item",
  partial: "Partial refund",
};
const FAULT: Record<Fault | "unset", string> = {
  buyer: "Buyer's side",
  seller: "Seller's side",
  none: "Nobody (e.g. carrier)",
  unset: "Not set (partial refunds)",
};
const CB_STATUS: Record<string, { label: string; tone: string }> = {
  open: { label: "Open", tone: "warn" },
  won: { label: "Won", tone: "ok" },
  lost: { label: "Lost", tone: "bad" },
};
const CB_OUTCOME: Record<string, string> = { recovered: "taken back from seller", absorbed: "Yabe took the loss" };

export default async function ReturnsPage() {
  await requireAdmin("/admin/returns");
  const r = await returnMetrics();
  const [r30, r90] = r.returns;
  const [c30, c90] = r.costs;
  const [k30, k90] = r.chargebacks;
  const incidentKinds = Object.keys(INCIDENT_LABEL) as Incident[];

  return (
    <>
      <div className="head">
        <div>
          <h1>Returns &amp; chargebacks</h1>
          <p className="sub">
            Where deals go wrong, what it costs Yabe, and who keeps showing up. Every number counts real deals listed
            further down, so any figure can be checked.
          </p>
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <span className="lbl">Money back after a problem, 30 days</span>
          <span className="n">{rate(r30.moneyBack, r30.paid)}</span>
          <span className="d">{r30.moneyBack} of {r30.paid} paid deals · 90 days: {rate(r90.moneyBack, r90.paid)}</span>
        </div>
        <div className="tile">
          <span className="lbl">Returned by mail, 30 days</span>
          <span className="n">{rate(r30.returned, r30.paid)}</span>
          <span className="d">{r30.returned} of {r30.paid} · 90 days: {rate(r90.returned, r90.paid)}</span>
        </div>
        <div className={`tile ${c90.netCents > 0 ? "hot" : ""}`}>
          <span className="lbl">Refunds cost Yabe, 90 days</span>
          <span className="n">{m(c90.netCents)}</span>
          <span className="d">net, on {c90.deals} refunded deal{c90.deals === 1 ? "" : "s"}</span>
        </div>
        <div className={`tile ${k90.open ? "hot" : ""}`}>
          <span className="lbl">Chargebacks, 90 days</span>
          <span className="n">{k90.opened}</span>
          <span className="d">{k90.open} open · {k90.won} won · {k90.lost} lost</span>
        </div>
        <a href="#repeat" className={`tile ${r.offenders.length ? "hot" : "calm"}`}>
          <span className="lbl">Members to look at</span>
          <span className="n">{r.offenders.length}</span>
          <span className="d">{REPEAT_THRESHOLD}+ returns or chargebacks in 90 days</span>
        </a>
      </div>

      <section className="block">
        <div className="sec">
          <h2>1. Returns and refunds</h2>
        </div>
        <div className="tblwrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Deals paid in the last…</th>
                <th className="n">30 days</th>
                <th className="n">90 days</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Paid deals</td><td className="n">{r30.paid}</td><td className="n">{r90.paid}</td></tr>
              <tr><td>Buyer reported a problem</td><td className="n">{r30.reported} ({rate(r30.reported, r30.paid)})</td><td className="n">{r90.reported} ({rate(r90.reported, r90.paid)})</td></tr>
              <tr><td className="sub2">Still waiting for staff</td><td className="n">{r30.stillOpen}</td><td className="n">{r90.stillOpen}</td></tr>
              <tr><td className="sub2">Turned down: seller paid</td><td className="n">{r30.sellerPaid}</td><td className="n">{r90.sellerPaid}</td></tr>
              {(["return", "buyer", "partial"] as const).map((o) => {
                const key = o === "return" ? "returned" : o === "buyer" ? "refunded" : "partial";
                return (
                  <tr key={o}>
                    <td className="sub2">{OUTCOME[o]}</td>
                    <td className="n">{r30[key]}</td>
                    <td className="n">{r90[key]}</td>
                  </tr>
                );
              })}
              <tr className="total"><td>Money back after a problem</td><td className="n">{r30.moneyBack} ({rate(r30.moneyBack, r30.paid)})</td><td className="n">{r90.moneyBack} ({rate(r90.moneyBack, r90.paid)})</td></tr>
            </tbody>
          </table>
        </div>
        <p className="fine">
          Counted by when the buyer paid, so recent deals may still get a problem report: buyers have until 3 days after
          delivery. A deal counts once, by its latest report.
        </p>
      </section>

      <section className="block">
        <div className="sec">
          <h2>2. Who was at fault, and what it cost</h2>
        </div>
        <div className="two" style={{ gap: 16 }}>
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Money back, by fault</th>
                  <th className="n">30 days</th>
                  <th className="n">90 days</th>
                </tr>
              </thead>
              <tbody>
                {(["seller", "buyer", "none", "unset"] as const).map((f) => (
                  <tr key={f}>
                    <td>{FAULT[f]}</td>
                    <td className="n">{r30.fault[f]}</td>
                    <td className="n">{r90.fault[f]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Full refunds and returns</th>
                  <th className="n">30 days</th>
                  <th className="n">90 days</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Shipping labels Yabe bought</td><td className="n">{m(c30.labelCents)}</td><td className="n">{m(c90.labelCents)}</td></tr>
                <tr><td>Card fees Stripe kept</td><td className="n">{m(c30.cardFeeCents)}</td><td className="n">{m(c90.cardFeeCents)}</td></tr>
                <tr><td>Less: Yabe kept (shipping, fees)</td><td className="n">{m(-c30.keptCents)}</td><td className="n">{m(-c90.keptCents)}</td></tr>
                <tr><td>Less: collected from at-fault sellers</td><td className="n">{m(-c30.collectedCents)}</td><td className="n">{m(-c90.collectedCents)}</td></tr>
                <tr className="total"><td>Net cost to Yabe</td><td className="n">{m(c30.netCents)}</td><td className="n">{m(c90.netCents)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <p className="fine">
          Fault is what staff chose when settling. Cost covers deals that ended in a full refund or return; a partial
          refund comes out of the seller&apos;s payout instead. Labels come from Shippo&apos;s prices, card fees from
          Stripe
          {c90.estimatedFees > 0 && <> ({c90.estimatedFees} not reported by Stripe yet, so estimated at 2.9% + 30¢)</>}.
          Cancellation fees still owed by sellers count once they&apos;re collected.
        </p>
      </section>

      <section className="block">
        <div className="sec">
          <h2>3. Chargebacks</h2>
          {r.lostToDecide > 0 && <Link href="/admin#attention">{r.lostToDecide} lost after payout, waiting for a decision →</Link>}
        </div>
        <div className="tblwrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Opened in the last…</th>
                <th className="n">30 days</th>
                <th className="n">90 days</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Chargebacks opened</td><td className="n">{k30.opened}</td><td className="n">{k90.opened}</td></tr>
              <tr><td className="sub2">Open (bank still deciding)</td><td className="n">{k30.open}</td><td className="n">{k90.open}</td></tr>
              <tr><td className="sub2">Won</td><td className="n">{k30.won}</td><td className="n">{k90.won}</td></tr>
              <tr><td className="sub2">Lost</td><td className="n">{k30.lost}</td><td className="n">{k90.lost}</td></tr>
              <tr><td>Charged on those deals</td><td className="n">{m(k30.disputedCents)}</td><td className="n">{m(k90.disputedCents)}</td></tr>
              <tr><td>Taken by the banks (after wins came back)</td><td className="n">{m(k30.money.takenCents)}</td><td className="n">{m(k90.money.takenCents)}</td></tr>
              <tr><td>Stripe chargeback fees</td><td className="n">{m(k30.money.feeCents)}</td><td className="n">{m(k90.money.feeCents)}</td></tr>
              <tr><td>Less: recovered (seller payout taken back or still held)</td><td className="n">{m(-k30.money.recoveredCents)}</td><td className="n">{m(-k90.money.recoveredCents)}</td></tr>
              <tr className="total"><td>Money lost to chargebacks</td><td className="n">{m(k30.money.netLossCents)}</td><td className="n">{m(k90.money.netLossCents)}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="fine">
          Money figures come from Yabe&apos;s books, which read Stripe once a day, so a chargeback from today shows its
          money tomorrow. While a chargeback is open, the bank already holds the money, so it counts as taken until it&apos;s won.
        </p>
      </section>

      <section className="block" id="repeat">
        <div className="sec">
          <h2>4. Members with {REPEAT_THRESHOLD} or more in 90 days</h2>
        </div>
        {r.offenders.length === 0 ? (
          <div className="empty">Nobody has {REPEAT_THRESHOLD} or more returns, turned-down reports or chargebacks in the last 90 days.</div>
        ) : (
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Member</th>
                  {incidentKinds.map((k) => (
                    <th key={k} className="n">{INCIDENT_LABEL[k]}</th>
                  ))}
                  <th className="n">Total</th>
                </tr>
              </thead>
              <tbody>
                {r.offenders.map((o) => (
                  <tr key={o.memberId}>
                    <td>
                      <Link href={`/admin/members/${o.memberId}`}><b>{o.member?.name ?? "Deleted member"}</b></Link>
                      {o.member?.suspendedAt && <> <span className="badge bad">suspended</span></>}
                      <div className="who">{o.member?.email}</div>
                    </td>
                    {incidentKinds.map((k) => (
                      <td key={k} className="n">{o.counts[k] ?? "–"}</td>
                    ))}
                    <td className="n"><b>{o.total}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="fine">
          As a buyer: chargebacks filed, returns settled on the buyer&apos;s side, and problem reports staff turned down. As
          a seller: deals that fell through on their side (late shipping, not as described) and chargebacks on their
          sales. A list for a closer look, not proof: check the member&apos;s deals before acting.
        </p>
      </section>

      <section className="block">
        <div className="sec">
          <h2>The deals behind these numbers</h2>
        </div>
        <h3 style={{ margin: "0 0 10px" }}>Money back after a problem, 90 days ({r.lists.moneyBack.length})</h3>
        {r.lists.moneyBack.length === 0 ? (
          <div className="empty" style={{ marginBottom: 24 }}>None.</div>
        ) : (
          <div className="tblwrap" style={{ marginBottom: 24 }}>
            <table className="ledger">
              <thead>
                <tr>
                  <th>Paid</th>
                  <th>Item</th>
                  <th>Buyer → seller</th>
                  <th>Outcome</th>
                  <th>Fault</th>
                  <th className="n">Price</th>
                </tr>
              </thead>
              <tbody>
                {r.lists.moneyBack.map((d) => (
                  <tr key={d.id}>
                    <td>{day(d.paidAt)}</td>
                    <td><Link href={`/admin/deals/${d.id}`}>{d.title}</Link></td>
                    <td>
                      <Link href={`/admin/members/${d.buyerId}`}>{d.buyerName}</Link> → <Link href={`/admin/members/${d.sellerId}`}>{d.sellerName}</Link>
                    </td>
                    <td>{OUTCOME[d.outcome as keyof typeof OUTCOME]}</td>
                    <td>{FAULT[d.fault ?? "unset"]}</td>
                    <td className="n">{formatMoney(d.priceCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h3 style={{ margin: "0 0 10px" }}>Chargebacks, 90 days ({r.lists.chargebacks.length})</h3>
        {r.lists.chargebacks.length === 0 ? (
          <div className="empty">None.</div>
        ) : (
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Opened</th>
                  <th>Item</th>
                  <th>Buyer → seller</th>
                  <th>Status</th>
                  <th className="n">Price</th>
                </tr>
              </thead>
              <tbody>
                {r.lists.chargebacks.map((d) => {
                  const s = CB_STATUS[d.chargeback ?? ""] ?? { label: d.chargeback, tone: "" };
                  return (
                    <tr key={d.id}>
                      <td>{day(d.chargebackOpenedAt)}</td>
                      <td><Link href={`/admin/deals/${d.id}`}>{d.title}</Link></td>
                      <td>
                        <Link href={`/admin/members/${d.buyerId}`}>{d.buyerName}</Link> → <Link href={`/admin/members/${d.sellerId}`}>{d.sellerName}</Link>
                      </td>
                      <td>
                        <span className={`badge ${s.tone}`}>{s.label}</span>
                        {d.chargebackOutcome && <span className="who"> {CB_OUTCOME[d.chargebackOutcome] ?? d.chargebackOutcome}</span>}
                      </td>
                      <td className="n">{formatMoney(d.priceCents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
