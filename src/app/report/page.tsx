import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { deal, listing, message, user } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { REPORT_REASONS } from "@/lib/rules";
import { ReportForm } from "./report-form";

export const metadata = { title: "Report a problem" };

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** One page for every report: a wanted post (?listing=), a member (?member=) or a chat message (?message=). */
export default async function ReportPage({ searchParams }: PageProps<"/report">) {
  const q = await searchParams;
  const pick = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : null);
  const listingId = pick("listing");
  const memberId = pick("member");
  const messageId = pick("message");
  const returnTo = `/report?${listingId ? `listing=${listingId}` : memberId ? `member=${memberId}` : `message=${messageId}`}`;
  const me = await requireUser(returnTo);

  let target: { type: "listing" | "member" | "message"; id: string; what: string; back: string } | null = null;
  if (listingId && isUuid(listingId)) {
    const [l] = await db.select({ title: listing.title }).from(listing).where(eq(listing.id, listingId));
    if (l) target = { type: "listing", id: listingId, what: `the wanted post "${l.title}"`, back: `/listings/${listingId}` };
  } else if (memberId) {
    const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, memberId));
    if (u) target = { type: "member", id: memberId, what: `the member ${u.name}`, back: "/" };
  } else if (messageId && isUuid(messageId)) {
    const [m] = await db
      .select({ body: message.body, photo: message.photoKey, dealId: message.dealId, sender: user.name })
      .from(message)
      .innerJoin(deal, eq(deal.id, message.dealId))
      .innerJoin(user, eq(user.id, message.senderId))
      .where(and(eq(message.id, messageId), or(eq(deal.buyerId, me.id), eq(deal.sellerId, me.id))));
    if (m) {
      const quote = m.photo ? "a photo" : `"${(m.body ?? "").slice(0, 120)}${(m.body ?? "").length > 120 ? "…" : ""}"`;
      target = { type: "message", id: messageId, what: `${quote} from ${m.sender}`, back: `/deals/${m.dealId}` };
    }
  }
  if (!target) notFound();

  return (
    <div className="authcard" style={{ maxWidth: 560 }}>
      <Link href={target.back} className="who">← Back</Link>
      <h1>Report a problem</h1>
      <p className="sub">You&apos;re reporting {target.what}. Yabe staff review every report, and the person you report never learns who reported them.</p>
      <ReportForm targetType={target.type} targetId={target.id} reasons={Object.entries(REPORT_REASONS)} back={target.back} />
    </div>
  );
}
