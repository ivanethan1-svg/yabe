import Link from "next/link";
import { requireAdmin, search } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { formatMoney } from "@/lib/money";
import type { DealStage } from "@/db/schema";

export const metadata = { title: "Staff: search" };

export default async function StaffSearchPage({ searchParams }: PageProps<"/admin/search">) {
  const { q } = await searchParams;
  const term = typeof q === "string" ? q : "";
  await requireAdmin(`/admin/search?q=${encodeURIComponent(term)}`);
  const r = await search(term);
  const none = r.members.length + r.deals.length + r.listings.length === 0;
  return (
    <>
      <Link href="/admin" className="who">← Staff home</Link>
      <form action="/admin/search" className="f" style={{ display: "flex", gap: 8, margin: "8px 0 24px" }}>
        <input name="q" defaultValue={term} placeholder="Member name or email, deal or listing id, or item title" aria-label="Search" style={{ flex: 1 }} />
        <button className="btn">Search</button>
      </form>
      {none && <div className="empty">{term.trim().length < 2 ? "Type at least 2 characters." : "Nothing found."}</div>}
      {r.members.length > 0 && (
        <>
          <h2 style={{ marginBottom: 12 }}>Members</h2>
          <div className="list" style={{ marginBottom: 24 }}>
            {r.members.map((m) => (
              <Link key={m.id} href={`/admin/members/${m.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                <div><h3>{m.name}</h3><div className="who">{m.email}</div></div>
                <strong>{m.suspended ? "Suspended" : ""}</strong>
              </Link>
            ))}
          </div>
        </>
      )}
      {r.deals.length > 0 && (
        <>
          <h2 style={{ marginBottom: 12 }}>Deals</h2>
          <div className="list" style={{ marginBottom: 24 }}>
            {r.deals.map((d) => (
              <Link key={d.id} href={`/admin/deals/${d.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                <div>
                  <h3>{d.title}</h3>
                  <div className="who">{d.buyerName} (buyer) · {d.sellerName} (seller) · {STAGE_LABEL[d.stage as DealStage]}</div>
                </div>
                <strong>{formatMoney(d.priceCents)}</strong>
              </Link>
            ))}
          </div>
        </>
      )}
      {r.listings.length > 0 && (
        <>
          <h2 style={{ marginBottom: 12 }}>Listings</h2>
          <div className="list">
            {r.listings.map((l) => (
              <Link key={l.id} href={`/listings/${l.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                <div><h3>{l.title}</h3><div className="who">Wanted by {l.buyerName} · {l.status}</div></div>
                <strong>{formatMoney(l.priceCents)}</strong>
              </Link>
            ))}
          </div>
        </>
      )}
    </>
  );
}
