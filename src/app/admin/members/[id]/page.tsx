import Link from "next/link";
import { notFound } from "next/navigation";
import { renameMemberAction, suspendMemberAction, unsuspendMemberAction } from "@/app/actions";
import { getMember, isAdmin, requireAdmin } from "@/lib/admin";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { formatMoney } from "@/lib/money";
import { StaffForm } from "../../staff-form";

export const metadata = { title: "Staff: member" };

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function StaffMemberPage({ params }: PageProps<"/admin/members/[id]">) {
  const { id } = await params;
  await requireAdmin(`/admin/members/${id}`);
  const m = await getMember(decodeURIComponent(id));
  if (!m) notFound();
  const u = m.user;
  const staff = isAdmin(u);
  return (
    <>
      <Link href="/admin" className="who">← Staff home</Link>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>{u.name}</h1>
          <p className="sub">
            {u.email} {u.emailVerified ? "(confirmed)" : "(not confirmed)"} · joined {day(u.createdAt)}
            {staff && " · staff"} · payouts {u.payoutsEnabled ? "set up" : "not set up"}
            {u.suspendedAt && <> · <b>suspended {day(u.suspendedAt)}</b></>}
            {m.owedCents > 0 && <> · <b>owes Yabe {formatMoney(m.owedCents)}</b> (taken from their next payout)</>}
          </p>
        </div>
      </div>
      <div className="case">
        <section style={{ display: "grid", gap: 24, alignContent: "start" }}>
          <div>
            <h2 style={{ marginBottom: 12 }}>Deals ({m.deals.length})</h2>
            {m.deals.length === 0 ? (
              <div className="empty">None.</div>
            ) : (
              <div className="list">
                {m.deals.map((d) => (
                  <Link key={d.id} href={`/admin/deals/${d.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                    <div><h3>{d.title}</h3><div className="who">{d.buyerId === u.id ? "Buying" : "Selling"} · {STAGE_LABEL[d.stage]}</div></div>
                    <strong>{formatMoney(d.priceCents)}</strong>
                  </Link>
                ))}
              </div>
            )}
          </div>
          <div>
            <h2 style={{ marginBottom: 12 }}>Wanted listings ({m.listings.length})</h2>
            {m.listings.length === 0 ? (
              <div className="empty">None.</div>
            ) : (
              <div className="list">
                {m.listings.map((l) => (
                  <Link key={l.id} href={`/listings/${l.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
                    <div><h3>{l.title}</h3><div className="who">{l.category} · {l.status}</div></div>
                    <strong>{formatMoney(l.priceCents)}</strong>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>
        <aside style={{ display: "grid", gap: 16, alignContent: "start" }}>
          <div className="panel">
            <b>Display name</b>
            <p className="note">Members can&apos;t change their own name. Change it here if they ask, or if it pretends to be Yabe.</p>
            <StaffForm action={renameMemberAction} fields={{ memberId: u.id }} text={{ name: "name", label: "Name", short: true, defaultValue: u.name }} label="Save name" />
          </div>
          {!staff && (
            <div className="panel">
              <b>{u.suspendedAt ? "Suspended" : "Suspend"}</b>
              {u.suspendedAt ? (
                <>
                  <p className="note">They&apos;re signed out and can&apos;t sign in. Their listings were taken down.</p>
                  <StaffForm action={unsuspendMemberAction} fields={{ memberId: u.id }} label="Lift the suspension" />
                </>
              ) : (
                <>
                  <p className="note">
                    Signs them out everywhere, blocks sign-in and takes their open listings down. Deals already under way
                    stay as they are: end each one from its deal page.
                  </p>
                  <StaffForm
                    action={suspendMemberAction}
                    fields={{ memberId: u.id }}
                    label="Suspend this account"
                    danger
                    confirmText={`Suspend ${u.name}?`}
                  />
                </>
              )}
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
