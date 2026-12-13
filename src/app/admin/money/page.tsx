import Link from "next/link";
import { resolveMoneyIssueAction, syncMoneyAction } from "@/app/actions";
import { StaffForm } from "@/app/admin/staff-form";
import { requireAdmin } from "@/lib/admin";
import { recentStaffActions } from "@/lib/audit";
import { addDays, bookDay } from "@/lib/books";
import { formatMoneyExact } from "@/lib/money";
import { accountNo, moneyNow, moneyReport, parseRange } from "@/lib/money-report";

export const metadata = { title: "Staff: money" };

// Always with cents, so every column of figures lines up on the decimal point.
const m = (cents: number) => (cents < 0 ? `−${formatMoneyExact(-cents)}` : formatMoneyExact(cents));
/** An amount taken away in the money flow. */
const less = (cents: number) => (cents === 0 ? formatMoneyExact(0) : `− ${m(cents)}`);
const when = (d: Date) =>
  d.toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function MoneyPage({ searchParams }: PageProps<"/admin/money">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);
  const range = parseRange(one(sp.from), one(sp.to));
  await requireAdmin(`/admin/money?from=${range.from}&to=${range.to}`, "money");
  const [r, now, activity] = await Promise.all([moneyReport(range), moneyNow(), recentStaffActions(30)]);
  const today = bookDay(new Date());
  const q = `from=${range.from}&to=${range.to}`;
  const profit = r.totalIncome - r.totalCosts - r.labels.cents;
  const preset = (label: string, from: string, to: string) => (
    <Link className="chip" aria-current={range.from === from && range.to === to} href={`/admin/money?from=${from}&to=${to}`}>
      {label}
    </Link>
  );
  const monthStart = `${today.slice(0, 8)}01`;

  return (
    <>
      <div className="head">
        <div>
          <h1>Money</h1>
          <p className="sub">
            Every dollar Yabe takes, holds, refunds and pays out, checked against Stripe each day. Days are Texas time. The
            bookkeeper downloads the daily entry for Business Central here.
          </p>
        </div>
      </div>

      <h2 style={{ marginBottom: 12 }}>Right now</h2>
      {now.issues.length > 0 && (
        <p className="alert" role="alert">
          {now.issues.length} thing{now.issues.length === 1 ? "" : "s"} to look at below.
        </p>
      )}
      {now.schedule && now.schedule.interval !== "manual" && (
        <p className="alert" role="alert">
          Stripe pays Yabe&apos;s whole balance to the bank automatically ({now.schedule.interval}), sellers&apos; held money
          included. Set payouts to manual in Stripe (Settings, Payouts). Yabe then sends only its own share each day.
        </p>
      )}
      {now.flow && now.flow.shortfall > 0 && (
        <p className="alert" role="alert">
          Stripe holds {m(now.flow.inStripe.total)}, {m(now.flow.shortfall)} less than open deals need. Refunds and seller
          payouts could fail until it&apos;s topped up.
        </p>
      )}
      {!now.flow ? (
        <div className="empty">Can&apos;t reach Stripe right now, so the balance isn&apos;t shown.</div>
      ) : (
        <div className="panel flow" style={{ marginTop: 12 }}>
          <table className="ledger flowtable">
            <tbody>
              <tr className="step">
                <td>
                  <b>1. In Stripe now</b>
                  <div className="who">
                    {m(now.flow.inStripe.available)} released by Stripe, {m(now.flow.inStripe.pending)} still arriving from
                    card payments.
                    {now.flow.inStripe.available < 0 && " Below zero only means refunds and payouts went out before recent payments were released. Normal for a few days."}
                  </div>
                </td>
                <td className="n big">{m(now.flow.inStripe.total)}</td>
              </tr>
              <tr className="step">
                <td>
                  <b>2. Waiting to be paid to sellers</b>
                  <div className="who">
                    {now.flow.forSellers.deals} open deal{now.flow.forSellers.deals === 1 ? "" : "s"}: the price minus Yabe&apos;s
                    fee. Sent when each buyer confirms, or 3 days after delivery.
                  </div>
                </td>
                <td className="n big">{less(now.flow.forSellers.cents)}</td>
              </tr>
              <tr>
                <td>
                  Also on those deals, not Yabe&apos;s yet
                  <div className="who">
                    Yabe&apos;s fees, shipping and sales tax. They become Yabe&apos;s when a deal finishes, and go back to the
                    buyer if it falls through.
                  </div>
                </td>
                <td className="n">{less(now.flow.notYetYabes)}</td>
              </tr>
              {now.flow.opening !== 0 && (
                <tr>
                  <td>
                    Already in Stripe when the books started
                    <div className="who">Old test money from before the reset. Not part of Yabe&apos;s books.</div>
                  </td>
                  <td className="n">{less(now.flow.opening)}</td>
                </tr>
              )}
              <tr>
                <td>
                  Kept in Stripe as a cushion
                  <div className="who">For chargebacks and Stripe&apos;s own monthly fees.</div>
                </td>
                <td className="n">{less(now.flow.cushion)}</td>
              </tr>
              <tr className="step">
                <td>
                  <b>3. Waiting to go to Yabe&apos;s bank</b>
                  <div className="who">
                    {m(now.flow.toBankToday)} can go today; the rest once Stripe releases recent card payments.
                    {now.schedule?.interval !== "manual" && " Not sent yet: Stripe payouts need to be set to manual first."}
                  </div>
                </td>
                <td className="n big">{m(now.flow.toBank)}</td>
              </tr>
              {now.flow.costs.map((c) => (
                <tr key={c.label}>
                  <td>
                    {c.label}
                    <div className="who">{c.note}</div>
                  </td>
                  <td className="n">{less(c.cents)}</td>
                </tr>
              ))}
              <tr className="step">
                <td>
                  <b>4. Yabe keeps, after costs still to come</b>
                  <div className="who">Before software, legal and other bills paid from the bank.</div>
                </td>
                <td className="n big">{m(now.flow.keeps)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", margin: "12px 0 24px" }}>
        <div style={{ width: 280 }}>
          <StaffForm action={syncMoneyAction} fields={{}} label="Check against Stripe now" />
        </div>
        <span className="who">
          {now.booksMatch === null
            ? now.sync?.error
              ? `Last check failed: ${now.sync.error}`
              : "Yabe's books haven't been checked against Stripe yet."
            : now.booksMatch
              ? `Yabe's books matched Stripe to the cent at the last check (${when(now.sync!.coveredTo!)}).`
              : "At the last check Yabe's books and Stripe disagreed. See below."}
        </span>
      </div>


      {now.issues.length > 0 && (
        <>
          <h2 style={{ margin: "8px 0 12px" }}>To look at ({now.issues.length})</h2>
          <div className="list" style={{ marginBottom: 32 }}>
            {now.issues.map((i) => (
              <div key={i.id} className="panel">
                <p className="note">{i.message}</p>
                <div className="who" style={{ margin: "6px 0 10px" }}>
                  Found {when(i.foundAt)}
                  {i.dealId && (
                    <>
                      {" · "}
                      <Link href={`/admin/deals/${i.dealId}`}>See the deal</Link>
                    </>
                  )}
                  {i.stripeId && ` · Stripe ${i.stripeId}`}
                </div>
                <details>
                  <summary className="who" style={{ cursor: "pointer" }}>Mark as handled</summary>
                  <StaffForm
                    action={resolveMoneyIssueAction}
                    fields={{ issueId: i.id }}
                    text={{ name: "note", label: "What you found or did (kept on record)", rows: 2 }}
                    label="Mark as handled"
                  />
                </details>
              </div>
            ))}
          </div>
        </>
      )}

      <h2 style={{ margin: "8px 0 12px" }}>Report</h2>
      <div className="filters">
        {preset("Yesterday", addDays(today, -1), addDays(today, -1))}
        {preset("Today so far", today, today)}
        {preset("Last 7 days", addDays(today, -7), addDays(today, -1))}
        {preset("This month so far", monthStart, today)}
      </div>
      <form action="/admin/money" className="f" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end", marginBottom: 20 }}>
        <label>
          From
          <input type="date" name="from" defaultValue={range.from} />
        </label>
        <label>
          To
          <input type="date" name="to" defaultValue={range.to} />
        </label>
        <button className="btn">Show</button>
      </form>

      <div className="stats">
        <div className="panel">
          Buyers paid<strong>{m(r.payments.cents)}</strong>
          <span className="who">{r.payments.count} payments</span>
        </div>
        <div className="panel">
          Refunded<strong>{m(r.refunds.cents)}</strong>
          <span className="who">{r.refunds.count} refunds</span>
        </div>
        <div className="panel">
          Sent to sellers<strong>{m(r.sellersPaid.cents)}</strong>
          <span className="who">{r.sellersPaid.count} payouts</span>
        </div>
        <div className="panel">
          Yabe&apos;s profit (estimate)<strong>{m(profit)}</strong>
          <span className="who">Income minus Stripe costs, losses and labels</span>
        </div>
      </div>

      <div className="two" style={{ marginBottom: 24 }}>
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Income</h3>
          <table className="ledger">
            <tbody>
              {r.income.map((x) => (
                <tr key={x.account}>
                  <td>{x.account}</td>
                  <td className="n">{m(x.cents)}</td>
                </tr>
              ))}
              <tr className="total">
                <td>Total</td>
                <td className="n">{m(r.totalIncome)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Costs</h3>
          <table className="ledger">
            <tbody>
              {r.costs.map((x) => (
                <tr key={x.account}>
                  <td>{x.account}</td>
                  <td className="n">{m(x.cents)}</td>
                </tr>
              ))}
              <tr>
                <td>
                  Shipping labels ({r.labels.count})
                  <div className="who">Billed by Shippo, booked from its bill</div>
                </td>
                <td className="n">{m(r.labels.cents)}</td>
              </tr>
              <tr className="total">
                <td>Total</td>
                <td className="n">{m(r.totalCosts + r.labels.cents)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="panel">
          <h3 style={{ marginBottom: 8 }}>Sales tax collected, by state</h3>
          {r.taxByState.length === 0 ? (
            <p className="who">None in these days.</p>
          ) : (
            <table className="ledger">
              <tbody>
                {r.taxByState.map(([st, cents]) => (
                  <tr key={st}>
                    <td>{st}</td>
                    <td className="n">{m(cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="who" style={{ marginTop: 8 }}>File with Stripe Tax&apos;s report; this is the cross-check.</p>
        </div>
      </div>

      <h2 style={{ margin: "8px 0 12px" }}>Daily entries for Business Central</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        One balanced entry per day. Download, then paste into a General Journal in Business Central (Edit in Excel), check
        and post. The backup lists every event behind the numbers, deal by deal.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        <a className="btn" href={`/admin/money/csv?${q}&kind=journal`}>Download journal (CSV)</a>
        <a className="btn ghost" href={`/admin/money/csv?${q}&kind=detail`}>Download backup (CSV)</a>
      </div>
      {r.journals.length === 0 ? (
        <div className="empty">No money moved in these days.</div>
      ) : (
        <div className="list" style={{ marginBottom: 32 }}>
          {r.journals.map((j) => (
            <div key={j.day} className="panel">
              <h3 style={{ marginBottom: 8 }}>
                {j.day} <span className="who">· {j.entries} events · document YABE-{j.day.replaceAll("-", "")}</span>
              </h3>
              <table className="ledger">
                <thead>
                  <tr>
                    <th>No.</th>
                    <th>Account</th>
                    <th className="n">Debit</th>
                    <th className="n">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {j.lines.map((l) => (
                    <tr key={l.account}>
                      <td>{accountNo(l.account)}</td>
                      <td>{l.account}</td>
                      <td className="n">{l.debit ? m(l.debit) : ""}</td>
                      <td className="n">{l.credit ? m(l.credit) : ""}</td>
                    </tr>
                  ))}
                  <tr className="total">
                    <td />
                    <td>Total</td>
                    <td className="n">{m(j.lines.reduce((s, l) => s + l.debit, 0))}</td>
                    <td className="n">{m(j.lines.reduce((s, l) => s + l.credit, 0))}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      <h2 style={{ margin: "8px 0 12px" }}>Staff activity</h2>
      {activity.length === 0 ? (
        <div className="empty">Nothing yet.</div>
      ) : (
        <table className="ledger" style={{ marginBottom: 32 }}>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
            </tr>
          </thead>
          <tbody>
            {activity.map((a, i) => (
              <tr key={i}>
                <td style={{ whiteSpace: "nowrap" }}>{when(a.at)}</td>
                <td>{a.staffName}</td>
                <td>
                  {a.action}
                  {a.targetType === "deal" && a.targetId && (
                    <>
                      {" · "}
                      <Link href={`/admin/deals/${a.targetId}`}>deal</Link>
                    </>
                  )}
                  {a.targetType === "member" && a.targetId && (
                    <>
                      {" · "}
                      <Link href={`/admin/members/${a.targetId}`}>member</Link>
                    </>
                  )}
                  {a.targetType === "money" && a.targetId && ` · ${a.targetId}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
