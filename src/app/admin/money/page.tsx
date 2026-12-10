import Link from "next/link";
import { resolveMoneyIssueAction, syncMoneyAction } from "@/app/actions";
import { StaffForm } from "@/app/admin/staff-form";
import { requireAdmin } from "@/lib/admin";
import { recentStaffActions } from "@/lib/audit";
import { addDays, bookDay } from "@/lib/books";
import { formatMoney } from "@/lib/money";
import { accountNo, moneyNow, moneyReport, parseRange } from "@/lib/money-report";

export const metadata = { title: "Staff: money" };

const m = (cents: number) => (cents < 0 ? `−${formatMoney(-cents)}` : formatMoney(cents));
const when = (d: Date) =>
  d.toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function MoneyPage({ searchParams }: PageProps<"/admin/money">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);
  const range = parseRange(one(sp.from), one(sp.to));
  await requireAdmin(`/admin/money?from=${range.from}&to=${range.to}`);
  const [r, now, activity] = await Promise.all([moneyReport(range), moneyNow(), recentStaffActions(30)]);
  const today = bookDay(new Date());
  const q = `from=${range.from}&to=${range.to}`;
  const profit = r.totalIncome - r.totalCosts - r.labels.cents;
  const stripeTotal = now.stripe?.total ?? null;
  const shortfall = now.stripe ? now.heldForOpenDeals - now.stripe.total : 0;
  const preset = (label: string, from: string, to: string) => (
    <Link className="chip" aria-current={range.from === from && range.to === to} href={`/admin/money?from=${from}&to=${to}`}>
      {label}
    </Link>
  );
  const monthStart = `${today.slice(0, 8)}01`;

  return (
    <>
      <Link href="/admin" className="who">← Staff home</Link>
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
      {shortfall > 0 && (
        <p className="alert" role="alert">
          Stripe holds {m(stripeTotal ?? 0)}, less than the {m(now.heldForOpenDeals)} open deals need. Refunds and seller
          payouts could fail until it&apos;s topped up.
        </p>
      )}
      <div className="stats">
        <div className="panel">
          In Stripe now<strong>{stripeTotal === null ? "Can't reach Stripe" : m(stripeTotal)}</strong>
          {now.stripe && <span className="who">{m(now.stripe.available)} available, {m(now.stripe.pending)} on its way</span>}
        </div>
        <div className="panel">
          Held for open deals<strong>{m(now.heldForOpenDeals)}</strong>
          <span className="who">Buyers&apos; payments not yet paid out or refunded (with their tax)</span>
        </div>
        <div className="panel">
          Deals in progress (books)<strong>{m(now.dealsInProgress)}</strong>
          <span className="who">The same money without sales tax</span>
        </div>
        <div className="panel">
          Sales tax collected<strong>{m(now.salesTaxOwed)}</strong>
          <span className="who">Since the books started, before any payment to the state</span>
        </div>
        <div className="panel">
          Stripe in the books<strong>{m(now.booksStripe)}</strong>
          <span className="who">
            {now.sync?.coveredTo
              ? `Checked up to ${when(now.sync.coveredTo)}`
              : now.sync?.error
                ? `Last check failed: ${now.sync.error}`
                : "Not checked yet"}
          </span>
        </div>
      </div>
      <div style={{ maxWidth: 320, marginBottom: 24 }}>
        <StaffForm action={syncMoneyAction} fields={{}} label="Check against Stripe now" />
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
        {preset("This month", monthStart, today)}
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
