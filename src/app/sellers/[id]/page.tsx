import Link from "next/link";
import { notFound } from "next/navigation";
import { getSellerProfile } from "@/lib/deals";
import { CATEGORIES, DISPUTE_WINDOW_DAYS } from "@/lib/rules";

export async function generateMetadata(props: PageProps<"/sellers/[id]">) {
  const s = await getSellerProfile((await props.params).id);
  return { title: s ? `${s.name} sells on Yabe` : "Seller" };
}

export default async function SellerPage(props: PageProps<"/sellers/[id]">) {
  const s = await getSellerProfile((await props.params).id);
  if (!s) notFound();
  const since = s.memberSince.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return (
    <div className="head">
      <div>
        <h1>{s.name}</h1>
        <p className="sub">
          Seller on Yabe since {since}. {s.completedSales} completed {s.completedSales === 1 ? "sale" : "sales"}.
        </p>
        <p>
          {s.name} sells pre-owned goods to buyers who posted what they want on Yabe ({CATEGORIES.join(", ").toLowerCase()}).
          Payment is held by Yabe until the buyer receives the item, and every order has a {DISPUTE_WINDOW_DAYS}-day window to report a problem.
        </p>
        <Link href={`/report?member=${s.id}`} className="who">Report this member</Link>
      </div>
    </div>
  );
}
