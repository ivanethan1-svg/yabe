import Link from "next/link";
import { listDisputes, needsAttention, requireAdmin, type DisputeRow } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { systemCheck } from "@/lib/health";
import { formatMoney } from "@/lib/money";
import { ModerationNumbers } from "./moderation-numbers";

export const metadata = { title: "Staff" };

const when = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function AdminPage() {
  await requireAdmin("/admin");
  const [{ open, resolved }, attention, checks] = await Promise.all([listDisputes(), needsAttention(), systemCheck()]);
  return (
    <>
      <div className="head">
        <div>
          <h1>Staff</h1>
          <p className="sub">
            Settle reported problems, review reports, look into deals that need a person, and look up any member, deal or listing.
          </p>
        </div>
      </div>
      <p style={{ marginBottom: 16 }}>
        <Link className="btn ghost" href="/admin/money">Money: daily books, Stripe checks, staff activity</Link>
      </p>
      <form action="/admin/search" className="f" style={{ display: "flex", gap: 8, marginBottom: 24 }}>
        <input name="q" placeholder="Member name or email, deal or listing id, or item title" aria-label="Search" style={{ flex: 1 }} />
        <button className="btn">Search</button>
      </form>
      <h2 style={{ marginBottom: 12 }}>System check</h2>
      <div className="list" style={{ marginBottom: 32 }}>
        {checks.map((c) => (
          <div key={c.label} className="row" style={{ gridTemplateColumns: "1fr" }}>
            <div>
              <h3>
                {c.ok ? "✅" : "⚠️"} {c.label}
              </h3>
              <div className="who">{c.detail}</div>
            </div>
          </div>
        ))}
      </div>
      <ModerationNumbers />
      <h2 style={{ marginBottom: 12 }}>Needs a person ({attention.length})</h2>
      {attention.length === 0 ? (
        <div className="empty">No chargebacks, lost packages or failing payouts.</div>
      ) : (
        <div className="list" style={{ marginBottom: 32 }}>
          {attention.map((a) => (
            <Link key={a.id} href={`/admin/deals/${a.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
              <div>
                <h3>{a.title}</h3>
                <div className="who">
                  {STAGE_LABEL[a.stage]}
                  {a.chargeback === "open" && " · chargeback open"}
                  {a.chargeback === "lost" && " · chargeback lost: end the deal (no refund is sent)"}
                  {a.lostFlaggedAt && a.stage === "shipped" && " · in transit too long, may be lost"}
                  {a.payoutFailures > 0 && a.stage === "delivered" && ` · payout failed ${a.payoutFailures}×`}
                </div>
              </div>
              <strong>{formatMoney(a.priceCents)}</strong>
            </Link>
          ))}
        </div>
      )}
      <h2 style={{ margin: "32px 0 12px" }}>Reported problems</h2>
      <h3 style={{ marginBottom: 12 }}>Waiting for a decision ({open.length})</h3>
      {open.length === 0 ? <div className="empty">Nothing to review. 🎉</div> : <Rows rows={open} />}
      <h3 style={{ margin: "24px 0 12px" }}>Recently settled</h3>
      {resolved.length === 0 ? <div className="empty">None yet.</div> : <Rows rows={resolved} />}
    </>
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
