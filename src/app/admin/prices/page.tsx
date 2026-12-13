import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { formatMoneyExact } from "@/lib/money";
import { priceRows, reasonsSince } from "@/lib/price-data";
import { isUntouched, reasonCounts, summarize, UNTOUCHED_DAYS } from "@/lib/price-data-rules";
import { MIN_FOR_RATE, share } from "@/lib/stats";

export const metadata = { title: "Staff: price data" };

const PERIODS = [30, 90, 365] as const;
const TZ = "America/Chicago";
const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const money = (c: number | null) => (c == null ? "–" : formatMoneyExact(c));
const hours = (h: number | null) => (h == null ? "–" : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`);

export default async function PricesPage({ searchParams }: PageProps<"/admin/prices">) {
  const sp = await searchParams;
  const days = PERIODS.find((p) => String(p) === sp.days) ?? 90;
  await requireAdmin(`/admin/prices?days=${days}`, "owner");
  const now = new Date();
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const [rows, reasons] = await Promise.all([priceRows(since), reasonsSince(since)]);
  const cats = summarize(rows, now);
  const all = summarize(rows.map((r) => ({ ...r, category: "All" })), now)[0];
  const untouched = rows.filter((r) => isUntouched(r, now));
  const groups = [
    { title: "Why buyers took posts down", list: reasonCounts(reasons.closed) },
    { title: "Why buyers backed out of deals", list: reasonCounts(reasons.buyerBackedOut) },
    { title: "Why sellers backed out of deals", list: reasonCounts(reasons.sellerBackedOut) },
  ];

  return (
    <>
      <div className="head">
        <div>
          <h1>Price data</h1>
          <p className="sub">
            What buyers ask, what sellers take, and what actually sells, from Yabe&apos;s own deals. Posts nobody accepts
            and sellers backing out over price are the signs a price is too low.
          </p>
        </div>
      </div>
      <div className="filters">
        {PERIODS.map((p) => (
          <Link key={p} className="chip" aria-current={p === days} href={`/admin/prices?days=${p}`}>
            Last {p} days
          </Link>
        ))}
      </div>

      <div className="tiles">
        <div className="tile">
          <span className="lbl">Posts</span>
          <span className="n">{all?.posts ?? 0}</span>
          <span className="d">median ask {money(all?.medianAskedCents ?? null)}</span>
        </div>
        <div className="tile">
          <span className="lbl">Got a seller</span>
          <span className="n">{share(all?.accepted ?? 0, all?.posts ?? 0)}</span>
          <span className="d">median wait {hours(all?.medianHoursToAccept ?? null)}</span>
        </div>
        <div className="tile">
          <span className="lbl">Sold</span>
          <span className="n">{all?.sold ?? 0}</span>
          <span className="d">sale vs. ask {all?.medianSoldVsAsked == null ? "–" : `${Math.round(all.medianSoldVsAsked * 100)}%`}</span>
        </div>
        <a href="#untouched" className={`tile ${untouched.length ? "hot" : "calm"}`}>
          <span className="lbl">Nobody bit</span>
          <span className="n">{untouched.length}</span>
          <span className="d">open {UNTOUCHED_DAYS}+ days with no seller</span>
        </a>
      </div>

      <section className="block">
        <div className="sec">
          <h2>By category</h2>
          <a href={`/admin/prices/csv?days=${days}`}>Download every post as a spreadsheet (CSV) →</a>
        </div>
        <div className="tblwrap">
          <table className="ledger wide">
            <thead>
              <tr>
                <th>Category</th>
                <th className="n">Posts</th>
                <th className="n">Median ask</th>
                <th className="n">Got a seller</th>
                <th className="n">Wait</th>
                <th className="n">Looked, per post</th>
                <th className="n">Counters</th>
                <th className="n">Sold</th>
                <th className="n">Median sale</th>
                <th className="n">Sale vs. ask</th>
                <th className="n">Nobody bit</th>
              </tr>
            </thead>
            <tbody>
              {cats.length === 0 && (
                <tr><td colSpan={11}>No posts in this period yet.</td></tr>
              )}
              {cats.map((c) => (
                <tr key={c.category}>
                  <td>{c.category}</td>
                  <td className="n">{c.posts}</td>
                  <td className="n">{money(c.medianAskedCents)}</td>
                  <td className="n">{share(c.accepted, c.posts)}</td>
                  <td className="n">{hours(c.medianHoursToAccept)}</td>
                  <td className="n">{c.avgViewers == null ? "–" : c.avgViewers.toFixed(1)}</td>
                  <td className="n">{c.counters}</td>
                  <td className="n">{c.sold}</td>
                  <td className="n">{money(c.medianSoldCents)}</td>
                  <td className="n">{c.medianSoldVsAsked == null ? "–" : `${Math.round(c.medianSoldVsAsked * 100)}%`}</td>
                  <td className="n">{c.untouched}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="fine">
          Counted by when the post went up. &quot;Wait&quot; is the median time until the first seller accepted.
          &quot;Looked, per post&quot; counts signed-in members other than the buyer, once each. &quot;Sale vs. ask&quot; is
          the median of sale price ÷ asked price: over 100% means sellers countered up and buyers paid it. On posts
          that took bids the ask is the starting price, so those pull it under 100%. A sale that was refunded
          doesn&apos;t count as sold. Under {MIN_FOR_RATE} posts, &quot;Got a seller&quot; shows the plain count instead
          of a percentage, and recent posts may still get a seller.
        </p>
      </section>

      <section className="block">
        <div className="sec">
          <h2>Why posts and deals ended</h2>
        </div>
        <div className="tblwrap">
          <table className="ledger">
            <tbody>
              {groups.map((g) => (
                <ReasonRows key={g.title} title={g.title} list={g.list} />
              ))}
              <tr className="total">
                <td>Cancelled because the buyer didn&apos;t pay in time</td>
                <td className="n">{reasons.unpaid}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="block" id="untouched">
        <div className="sec">
          <h2>Open {UNTOUCHED_DAYS}+ days, no seller yet</h2>
        </div>
        <div className="tblwrap">
          <table className="ledger wide">
            <thead>
              <tr>
                <th>Posted</th>
                <th>Item</th>
                <th>Category</th>
                <th className="n">Ask</th>
                <th className="n">Sellers who looked</th>
                <th className="n">Category median sale</th>
              </tr>
            </thead>
            <tbody>
              {untouched.length === 0 && (
                <tr><td colSpan={6}>None right now.</td></tr>
              )}
              {untouched.map((r) => (
                <tr key={r.listingId}>
                  <td>{day(r.postedAt)}</td>
                  <td>
                    <Link href={`/listings/${r.listingId}`}>{r.title}</Link>
                    {r.brand && <span className="who"> · {r.brand}</span>}
                  </td>
                  <td>{r.category}</td>
                  <td className="n">{money(r.askedCents)}</td>
                  <td className="n">{r.viewers}</td>
                  <td className="n">{money(cats.find((c) => c.category === r.category)?.medianSoldCents ?? null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function ReasonRows({ title, list }: { title: string; list: { reason: string; label: string; count: number }[] }) {
  return (
    <>
      <tr className="total">
        <td>{title}</td>
        <td className="n">{list.reduce((n, r) => n + r.count, 0)}</td>
      </tr>
      {list.map((r) => (
        <tr key={r.reason}>
          <td className="sub2">{r.label}</td>
          <td className="n">{r.count}</td>
        </tr>
      ))}
    </>
  );
}
