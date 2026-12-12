import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { isSort, memberLog, needsWatching, type Mark, type Sort } from "@/lib/member-log";

export const metadata = { title: "Staff: members" };

const TZ = "America/Chicago";
const day = (d: Date | null) => (d ? d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" }) : "–");

/** The count columns. Upheld reports show inside "Reported", as "2 (1 upheld)". */
const COLUMNS: [Mark, string][] = [
  ["refund_received", "Refunds they got"],
  ["refund_on_sale", "Refunds on their sales"],
  ["chargeback_filed", "Chargebacks they filed"],
  ["chargeback_on_sale", "Chargebacks on their sales"],
  ["at_fault", "Found at fault"],
  ["report_turned_down", "Problem reports turned down"],
  ["reported", "Reported by members"],
];

export default async function StaffMembersPage({ searchParams }: PageProps<"/admin/members">) {
  const q = await searchParams;
  const sort: Sort = isSort(q.sort) ? q.sort : "total";
  const everyone = q.show === "all";
  await requireAdmin("/admin/members");
  const all = await memberLog(sort);
  const watch = all.filter(needsWatching);
  const rows = everyone ? all : watch;
  const sum = (k: Mark) => all.reduce((n, r) => n + r.counts[k], 0);
  const link = (s: Sort, show = everyone) => `/admin/members?sort=${s}${show ? "&show=all" : ""}`;
  const heading = (s: Sort, label: string) => (
    <th key={s} className="n" style={{ whiteSpace: "normal", minWidth: 84, verticalAlign: "bottom" }} aria-sort={sort === s ? "descending" : undefined}>
      <Link href={link(s)} title="Sort by this column">
        {label}
        {sort === s ? " ↓" : ""}
      </Link>
    </th>
  );

  return (
    <>
      <div className="head">
        <div>
          <h1>Members</h1>
          <p className="sub">
            Everyone with a Yabe account, and how often refunds, chargebacks and reports have touched them since they
            joined. Click a column to sort by it, and a name for that member&apos;s full history.
          </p>
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <span className="lbl">Members</span>
          <span className="n">{all.length}</span>
          <span className="d">{all.filter((r) => r.suspendedAt).length} suspended</span>
        </div>
        <div className={`tile ${watch.length ? "hot" : "calm"}`}>
          <span className="lbl">On the watch list</span>
          <span className="n">{watch.length}</span>
          <span className="d">anything marked against them</span>
        </div>
        <div className="tile">
          <span className="lbl">Deals refunded</span>
          <span className="n">{sum("refund_received")}</span>
          <span className="d">all time</span>
        </div>
        <div className="tile">
          <span className="lbl">Chargebacks</span>
          <span className="n">{sum("chargeback_filed")}</span>
          <span className="d">all time</span>
        </div>
        <div className="tile">
          <span className="lbl">Reports about members</span>
          <span className="n">{sum("reported")}</span>
          <span className="d">{sum("report_upheld")} upheld by staff</span>
        </div>
      </div>

      <section className="block">
        <div className="sec">
          <h2>
            {everyone ? "Everyone" : "Watch list"} ({rows.length})
          </h2>
          <Link href={link(sort, !everyone)}>{everyone ? "Show only the watch list" : `Show all ${all.length} members`} →</Link>
        </div>
        {rows.length === 0 ? (
          <div className="empty">
            {everyone ? "No members yet." : "Nobody has a refund, chargeback or report against them, and nobody is suspended."}
          </div>
        ) : (
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th style={{ verticalAlign: "bottom" }}>Member</th>
                  {COLUMNS.map(([k, label]) => heading(k, label))}
                  {heading("total", "Total")}
                  {heading("last", "Latest")}
                  {heading("joined", "Joined")}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/admin/members/${r.id}`}>
                        <b>{r.name}</b>
                      </Link>
                      {r.suspendedAt && (
                        <>
                          {" "}
                          <span className="badge bad">suspended</span>
                        </>
                      )}
                      <div className="who">{r.email}</div>
                    </td>
                    {COLUMNS.map(([k]) => (
                      <td key={k} className="n">
                        {r.counts[k] || "–"}
                        {k === "reported" && r.counts.report_upheld > 0 && ` (${r.counts.report_upheld} upheld)`}
                      </td>
                    ))}
                    <td className="n">
                      <b>{r.total || "–"}</b>
                    </td>
                    <td className="n">{day(r.lastAt)}</td>
                    <td className="n">{day(r.joinedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="fine">
          A refund counts for both sides of the deal, whoever was at fault. &quot;Found at fault&quot; is what staff
          decided when settling a problem, or a seller who didn&apos;t ship in time. &quot;Turned down&quot; is a
          buyer&apos;s problem report that staff settled for the seller. &quot;Upheld&quot; means staff acted on the
          report (warned, removed a post or suspended). Total counts
          each deal or report once, even when it shows in two columns. These are all-time counts; the{" "}
          <Link href="/admin/returns#repeat">Returns &amp; chargebacks page</Link> lists who had two or more in the last 90
          days.
        </p>
      </section>
    </>
  );
}
