import Link from "next/link";
import { CategoryArt } from "@/components/category-art";
import { stageLabel } from "@/lib/deal-rules";
import { listDealsForUser } from "@/lib/deals";
import { formatMoney } from "@/lib/money";
import { requireUser } from "@/lib/session";

export const metadata = { title: "Deals" };

export default async function DealsPage() {
  const me = await requireUser("/deals");
  const deals = await listDealsForUser(me.id);
  return (
    <>
      <div className="head">
        <div>
          <h1>Your deals</h1>
          <p className="sub">Offers you accepted as a seller, and sellers who accepted your wanted listings.</p>
        </div>
      </div>
      {deals.length === 0 ? (
        <div className="empty">
          No deals yet. <Link href="/">Browse the wanted board</Link> to accept an offer, or{" "}
          <Link href="/post">post what you want</Link>.
        </div>
      ) : (
        <div className="list">
          {deals.map((d) => (
            <Link key={d.id} href={`/deals/${d.id}`} className="row">
              <div className="art"><CategoryArt category={d.category} /></div>
              <div>
                <h3>{d.title}</h3>
                <div className="who">
                  {d.role === "seller" ? `Selling to ${d.buyerName}` : `Buying from ${d.sellerName}`} · {stageLabel(d.stage, d.category)}
                </div>
              </div>
              <strong>{formatMoney(d.priceCents)}</strong>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
