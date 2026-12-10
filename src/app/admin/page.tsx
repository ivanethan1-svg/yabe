import Link from "next/link";
import { listDisputes, requireAdmin, type DisputeRow } from "@/lib/admin";
import { formatMoney } from "@/lib/money";

export const metadata = { title: "Staff: reported problems" };

const when = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function AdminPage() {
  await requireAdmin("/admin");
  const { open, resolved } = await listDisputes();
  return (
    <>
      <div className="head">
        <div>
          <h1>Reported problems</h1>
          <p className="sub">
            When a buyer reports a problem, the money stays on hold until you decide here: pay the seller, or refund
            the buyer.
          </p>
        </div>
      </div>
      <h2 style={{ marginBottom: 12 }}>Waiting for a decision ({open.length})</h2>
      {open.length === 0 ? <div className="empty">Nothing to review. 🎉</div> : <Rows rows={open} />}
      <h2 style={{ margin: "32px 0 12px" }}>Recently settled</h2>
      {resolved.length === 0 ? <div className="empty">None yet.</div> : <Rows rows={resolved} />}
    </>
  );
}

function Rows({ rows }: { rows: DisputeRow[] }) {
  return (
    <div className="list">
      {rows.map((r) => (
        <Link key={r.dealId + r.openedAt.toISOString()} href={`/admin/disputes/${r.dealId}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
          <div>
            <h3>{r.title}</h3>
            <div className="who">
              {r.buyerName} (buyer) vs {r.sellerName} (seller) · reported {when(r.openedAt)}
              {r.resolvedAt && ` · settled ${when(r.resolvedAt)}: ${r.decision === "buyer" ? "buyer refunded" : "seller paid"}`}
            </div>
            <div className="who" style={{ marginTop: 4 }}>&ldquo;{r.reason.length > 160 ? `${r.reason.slice(0, 160)}…` : r.reason}&rdquo;</div>
          </div>
          <strong>{formatMoney(r.priceCents)}</strong>
        </Link>
      ))}
    </div>
  );
}
