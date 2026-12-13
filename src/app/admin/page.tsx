import Link from "next/link";
import { listDisputes, needsAttention, openMoneyIssues, requireAdmin, type DisputeRow } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { systemCheck } from "@/lib/health";
import { formatMoney, formatMoneyExact } from "@/lib/money";
import { moderationNumbers } from "@/lib/moderation";
import { returnMetrics } from "@/lib/returns";
import { BUSINESS_DAYS, businessNumbers, type BusinessPeriod } from "@/lib/business";
import { change, isRate, share } from "@/lib/stats";
import { resetTestDataAction } from "@/app/actions";
import { stripeIsLive } from "@/lib/mode";
import { ModerationNumbers } from "./moderation-numbers";
import { StaffForm } from "./staff-form";

export const metadata = { title: "Staff" };

const TZ = "America/Chicago";
const when = (d: Date) => d.toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const hours = (h: number) => (h < 1 ? "under an hour" : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} days`);
const age = (d: Date) => hours((Date.now() - d.getTime()) / 3_600_000);

export default async function AdminPage() {
  const me = await requireAdmin("/admin");
  const owner = me.staffRole === "owner";
  const [{ open, resolved }, attention, checks, moneyIssues, mod, rm, biz] = await Promise.all([
    listDisputes(),
    needsAttention(),
    systemCheck(),
    openMoneyIssues(),
    moderationNumbers(),
    returnMetrics(),
    businessNumbers(),
  ]);
  const failing = checks.filter((c) => !c.ok).length;
  const r90 = rm.returns[1];
  const cb90 = rm.chargebacks[1];
  const now = new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <>
      <div className="head">
        <div>
          <h1>Overview</h1>
          <p className="sub">What needs a person right now, then how Yabe is doing. As of {now} Central.</p>
        </div>
      </div>

      <div className="tiles" aria-label="To do">
        <Tile href="#attention" label="Needs a person" n={attention.length} detail="chargebacks, lost packages, failed payouts" />
        <Tile
          href="#problems"
          label="Problem reports waiting"
          n={open.length}
          detail={open.length ? `oldest ${age(open[0].openedAt)} old` : "buyers' reports on deals"}
        />
        <Tile
          href="/admin/reports"
          label="Member reports waiting"
          n={mod.waiting}
          detail={mod.oldestWaitingHours !== null ? `oldest ${hours(mod.oldestWaitingHours)} old` : "posts and members reported"}
        />
        {owner && <Tile href="/admin/money" label="Money issues" n={moneyIssues} detail="from the daily Stripe check" />}
        <Tile href="#system" label="System check" n={failing} detail={failing ? `${failing} of ${checks.length} need a look` : `all ${checks.length} fine`} />
      </div>

      <div className="cols">
        <div>
          <section className="block" id="attention">
            <div className="sec">
              <h2>Needs a person</h2>
            </div>
            {attention.length === 0 ? (
              <div className="empty">No chargebacks, lost packages or failing payouts.</div>
            ) : (
              <div className="list">
                {attention.map((a) => (
                  <Link key={a.id} href={`/admin/deals/${a.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                    <div>
                      <h3>{a.title}</h3>
                      <div className="who">
                        {STAGE_LABEL[a.stage]}
                        {a.chargeback === "open" && " · chargeback open"}
                        {a.chargeback === "lost" &&
                          (a.stage === "completed"
                            ? " · chargeback lost after the seller was paid: decide who carries it"
                            : " · chargeback lost: end the deal (no refund is sent)")}
                        {a.lostFlaggedAt && a.stage === "shipped" && " · in transit too long, may be lost"}
                        {a.payoutFailures > 0 && a.stage === "delivered" && ` · payout failed ${a.payoutFailures}×`}
                      </div>
                    </div>
                    <strong>{formatMoney(a.priceCents)}</strong>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="block" id="problems">
            <div className="sec">
              <h2>Problem reports waiting ({open.length})</h2>
            </div>
            {open.length === 0 ? <div className="empty">Nothing to decide.</div> : <Rows rows={open} />}
          </section>
        </div>

        <aside>
          <section className="block">
            <div className="sec">
              <h2>Returns and chargebacks</h2>
              <Link href="/admin/returns">All numbers →</Link>
            </div>
            <div className="tiles" style={{ marginBottom: 8, gridTemplateColumns: "1fr 1fr" }}>
              <div className="tile">
                <span className="lbl">Money back, 90 days</span>
                <span className="n">{share(r90.moneyBack, r90.finished)}</span>
                <span className="d">{isRate(r90.finished) ? `${r90.moneyBack} of ${r90.finished} finished deals` : "finished deals with a problem"}</span>
              </div>
              <div className={`tile ${cb90.open ? "hot" : ""}`}>
                <span className="lbl">Chargebacks, 90 days</span>
                <span className="n">{cb90.opened}</span>
                <span className="d">{cb90.open} open · {cb90.won} won · {cb90.lost} lost</span>
              </div>
            </div>
            {rm.offenders.length > 0 && (
              <p className="note">
                <Link href="/admin/returns#repeat">
                  {rm.offenders.length} member{rm.offenders.length === 1 ? "" : "s"} with 2 or more returns or chargebacks in 90 days →
                </Link>
              </p>
            )}
          </section>

          <section className="block" id="system">
            <div className="sec">
              <h2>System check</h2>
            </div>
            {failing === 0 ? (
              <p className="note">All {checks.length} checks are fine.</p>
            ) : (
              <Checks list={checks.filter((c) => !c.ok)} />
            )}
            {checks.length > failing && (
              <details className="more" style={{ marginTop: 8 }}>
                <summary>{failing === 0 ? `Show all ${checks.length}` : `Show the ${checks.length - failing} that are fine`}</summary>
                <div style={{ marginTop: 8 }}>
                  <Checks list={checks.filter((c) => c.ok)} />
                </div>
              </details>
            )}
          </section>
        </aside>
      </div>

      <section className="block">
        <div className="sec">
          <h2>How Yabe is doing</h2>
        </div>
        <Business cur={biz.current} prev={biz.previous} showIncome={owner} />
      </section>

      <section className="block">
        <ModerationNumbers n={mod} />
      </section>

      <section className="block">
        <div className="sec">
          <h2>Recently settled problems</h2>
        </div>
        {resolved.length === 0 ? (
          <div className="empty">None yet.</div>
        ) : (
          <>
            <Rows rows={resolved.slice(0, RECENT)} />
            {resolved.length > RECENT && (
              <details className="more" style={{ marginTop: 12 }}>
                <summary>Show {resolved.length - RECENT} older</summary>
                <div style={{ marginTop: 12 }}>
                  <Rows rows={resolved.slice(RECENT)} />
                </div>
              </details>
            )}
          </>
        )}
      </section>

      {owner && !stripeIsLive() && (
        <details className="danger">
          <summary>Test mode: start clean</summary>
          <div style={{ display: "grid", gap: 12, maxWidth: 640 }}>
            <p className="note">
              Deletes every listing, deal, chat and photo, payment, label record, problem report, member report, queued
              email, and Yabe&apos;s books, so the site looks like launch day. Member accounts, sign-ins, staff access,
              settings and the staff activity logs stay. This can&apos;t be undone, and it doesn&apos;t work once Yabe uses
              live Stripe.
            </p>
            <p className="who">
              To start the Money page at $0 too, delete Stripe&apos;s test data first. Sellers whose Stripe test account is
              gone then set up payouts again.
            </p>
            <StaffForm
              action={resetTestDataAction}
              fields={{}}
              text={{ name: "confirm", label: "Type RESET to confirm", short: true }}
              label="Reset all test data"
              danger
              confirmText="Delete all test listings, deals, payments and books? This can't be undone."
            />
          </div>
        </details>
      )}
    </>
  );
}

function Checks({ list }: { list: { label: string; ok: boolean; detail: string }[] }) {
  return (
    <ul className="checks">
      {list.map((c) => (
        <li key={c.label}>
          <span className={`light ${c.ok ? "" : "bad"}`} aria-label={c.ok ? "fine" : "needs a look"} />
          <div>
            <b>{c.label}</b>
            <div className="who">{c.detail}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** How many settled problems show before the rest fold away. */
const RECENT = 5;

/** The last 30 days next to the 30 before, so staff see direction, not just a number. */
function Business({ cur, prev, showIncome }: { cur: BusinessPeriod; prev: BusinessPeriod; showIncome: boolean }) {
  const avg = (p: BusinessPeriod) => (p.dealsPaid ? Math.round(p.salesCents / p.dealsPaid) : null);
  const count = (label: string, key: "members" | "posts" | "dealsStarted" | "dealsPaid" | "dealsCompleted") => ({
    label,
    now: String(cur[key]),
    before: String(prev[key]),
    change: change(cur[key], prev[key]),
  });
  const money = (label: string, a: number, b: number) => ({ label, now: formatMoneyExact(a), before: formatMoneyExact(b), change: change(a, b, formatMoneyExact) });
  const a = avg(cur);
  const b = avg(prev);
  const rows = [
    count("New members", "members"),
    count("Wanted posts", "posts"),
    count("Deals started", "dealsStarted"),
    count("Deals paid", "dealsPaid"),
    money("Sales paid", cur.salesCents, prev.salesCents),
    { label: "Average sale", now: a === null ? "–" : formatMoneyExact(a), before: b === null ? "–" : formatMoneyExact(b), change: a === null || b === null ? "–" : change(a, b, formatMoneyExact) },
    count("Deals finished", "dealsCompleted"),
    ...(showIncome ? [money("Yabe earned", cur.incomeCents, prev.incomeCents)] : []),
  ];
  return (
    <>
      <div className="tblwrap">
        <table className="ledger figs wide" style={{ minWidth: 500 }}>
          <thead>
            <tr>
              <th></th>
              <th className="n">Last {BUSINESS_DAYS} days</th>
              <th className="n">{BUSINESS_DAYS} days before</th>
              <th className="n">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                <td className="n"><b>{r.now}</b></td>
                <td className="n">{r.before}</td>
                <td className="n">{r.change}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine">
        Each row counts by the day it happened: a sale counts on the day the buyer paid, whenever the post went up.
        A deal starts when a seller accepts a post or the buyer picks a bid, and finishes when the seller is paid.
        Sales paid adds up item prices, before shipping, fees and tax. Change shows a percentage only when the earlier
        number is 10 or more. Test accounts and test deals count until the test data is cleared.
        {showIncome && <> Yabe earned is fees and shipping charged, from the books, before costs; costs and profit are on the <Link href="/admin/money">Money page</Link>.</>}
      </p>
    </>
  );
}

/** A to-do count. Red when something is waiting, green when it's clear. */
function Tile({ href, label, n, detail }: { href: string; label: string; n: number; detail: string }) {
  return (
    <Link href={href} className={`tile ${n > 0 ? "hot" : "calm"}`}>
      <span className="lbl">{label}</span>
      <span className="n">{n}</span>
      <span className="d">{detail}</span>
    </Link>
  );
}

const DECISION: Record<string, string> = {
  seller: "seller paid",
  buyer: "buyer refunded",
  partial: "partial refund",
  return: "returned",
};

function Rows({ rows }: { rows: DisputeRow[] }) {
  return (
    <div className="list">
      {rows.map((r) => (
        <Link key={r.dealId + r.openedAt.toISOString()} href={`/admin/deals/${r.dealId}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
          <div>
            <h3>{r.title}</h3>
            <div className="who">
              {r.buyerName} (buyer) vs {r.sellerName} (seller) · reported {when(r.openedAt)}
              {r.resolvedAt && ` · settled ${when(r.resolvedAt)}: ${DECISION[r.decision ?? ""] ?? r.decision}`}
            </div>
            <div className="who" style={{ marginTop: 4 }}>&ldquo;{r.reason.length > 160 ? `${r.reason.slice(0, 160)}…` : r.reason}&rdquo;</div>
          </div>
          <strong>{formatMoney(r.priceCents)}</strong>
        </Link>
      ))}
    </div>
  );
}
