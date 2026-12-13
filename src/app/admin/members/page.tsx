import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { isSort, memberLog, needsWatching, type Mark, type MemberRow, type Sort } from "@/lib/member-log";

export const metadata = { title: "Staff: members" };

const TZ = "America/Chicago";
const thisYear = new Date().toLocaleDateString("en-US", { timeZone: TZ, year: "numeric" });
/** "Dec 10", with the year only when it isn't this year. */
function day(d: Date | null) {
  if (!d) return "–";
  const sameYear = d.toLocaleDateString("en-US", { timeZone: TZ, year: "numeric" }) === thisYear;
  return d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: sameYear ? undefined : "numeric" });
}
/** More rows than this and the page says so instead of growing without end. */
const MAX_ROWS = 500;

/** The count columns, in table order. `phone` is how a count reads in the one-line summary on small screens. */
const COLUMNS: { kind: Mark; group: "buyer" | "seller" | "either"; label: string; phone: (n: number) => string }[] = [
  { kind: "refund_received", group: "buyer", label: "Refunds", phone: (n) => `${n} refund${n === 1 ? "" : "s"} as buyer` },
  { kind: "chargeback_filed", group: "buyer", label: "Chargebacks", phone: (n) => `${n} chargeback${n === 1 ? "" : "s"} filed` },
  { kind: "report_turned_down", group: "buyer", label: "Claims turned down", phone: (n) => `${n} claim${n === 1 ? "" : "s"} turned down` },
  { kind: "refund_on_sale", group: "seller", label: "Refunds", phone: (n) => `${n} refund${n === 1 ? "" : "s"} on sales` },
  { kind: "chargeback_on_sale", group: "seller", label: "Chargebacks", phone: (n) => `${n} chargeback${n === 1 ? "" : "s"} on sales` },
  { kind: "at_fault", group: "either", label: "At fault", phone: (n) => `at fault ${n}×` },
  { kind: "reported", group: "either", label: "Reported", phone: (n) => `reported ${n}×` },
];
const span = (g: string) => COLUMNS.filter((c) => c.group === g).length;

function summary(r: MemberRow) {
  const parts = COLUMNS.filter((c) => r.counts[c.kind] > 0).map((c) => c.phone(r.counts[c.kind]));
  return parts.length ? parts.join(" · ") : "Nothing against them";
}

export default async function StaffMembersPage({ searchParams }: PageProps<"/admin/members">) {
  const q = await searchParams;
  const everyone = q.show === "all";
  const sort: Sort = isSort(q.sort) ? q.sort : everyone ? "joined" : "total";
  await requireAdmin("/admin/members");
  const all = await memberLog(sort);
  const watch = all.filter(needsWatching);
  const list = everyone ? all : watch;
  const rows = list.slice(0, MAX_ROWS);
  const suspended = all.filter((r) => r.suspendedAt).length;
  const link = (s: Sort, show = everyone) => `/admin/members?sort=${s}${show ? "&show=all" : ""}`;
  const heading = (s: Sort, label: string, wide = true) => (
    <th key={s} className={wide ? "n wide" : "n"} style={{ verticalAlign: "bottom" }} aria-sort={sort === s ? "descending" : undefined}>
      <Link href={link(s)} title={`Sort by ${label.toLowerCase()}, most first`}>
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
            {all.length} member{all.length === 1 ? "" : "s"} · <b>{watch.length} on the watch list</b> · {suspended} suspended.
            The watch list is anyone with a refund, chargeback, fault or report on record, counted since they joined.
          </p>
        </div>
      </div>

      <section className="block">
        <div className="sec">
          <h2>
            {everyone ? "Everyone" : "Watch list"} ({list.length}){sort === "joined" && ", newest first"}
          </h2>
          <Link href={everyone ? "/admin/members" : "/admin/members?show=all"}>
            {everyone ? "Show only the watch list" : `Show all ${all.length} members`} →
          </Link>
        </div>
        {rows.length === 0 ? (
          <div className="empty">
            {everyone ? "No members yet." : "Nobody has a refund, chargeback, fault or report on record, and nobody is suspended."}
          </div>
        ) : (
          <div className="tblwrap">
            <table className="ledger">
              <thead>
                <tr className="wide">
                  <th className="grp" />
                  <th className="grp wide" colSpan={span("buyer")}>As a buyer</th>
                  <th className="grp wide" colSpan={span("seller")}>As a seller</th>
                  <th className="grp wide" colSpan={span("either") + 2} />
                </tr>
                <tr>
                  <th style={{ verticalAlign: "bottom" }}>Member</th>
                  {COLUMNS.map((c) => heading(c.kind, c.label))}
                  {heading("total", "Total", false)}
                  {heading("last", "Latest", false)}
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
                      <div className="who wide" style={{ whiteSpace: "nowrap" }}>
                        {r.email} · joined {day(r.joinedAt)}
                      </div>
                      <div className="who narrow">{summary(r)}</div>
                    </td>
                    {COLUMNS.map((c) => {
                      const n = r.counts[c.kind];
                      return (
                        <td key={c.kind} className={n ? "n wide" : "n wide zero"}>
                          {n || "–"}
                          {c.kind === "reported" && r.counts.report_upheld > 0 && ` (${r.counts.report_upheld} upheld)`}
                        </td>
                      );
                    })}
                    <td className={r.total ? "n" : "n zero"}>
                      <b>{r.total || "–"}</b>
                    </td>
                    <td className={r.lastAt ? "n" : "n zero"}>{day(r.lastAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.length > MAX_ROWS && (
          <p className="fine">
            Showing the first {MAX_ROWS} of {list.length}. Use the search box above to find a member by name or email.
          </p>
        )}
        <p className="fine">
          A refund counts for both the buyer and the seller, whoever caused it. &quot;Claims turned down&quot; are problem
          reports staff settled for the seller. &quot;At fault&quot; is what staff decided, or a seller who didn&apos;t
          ship in time. &quot;Reported&quot; leaves out reports that were dismissed. Total counts each deal or report
          once. For who had two or more in the last 90 days, see{" "}
          <Link href="/admin/returns#repeat">Returns &amp; chargebacks</Link>.
        </p>
      </section>
    </>
  );
}
