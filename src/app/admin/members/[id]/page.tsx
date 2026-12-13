import Link from "next/link";
import { notFound } from "next/navigation";
import { renameMemberAction, suspendMemberAction, unsuspendMemberAction, waiveSellerChargeAction } from "@/app/actions";
import { getMember, requireAdmin } from "@/lib/admin";
import { staffRoleOf } from "@/lib/staff";
import { STAGE_LABEL } from "@/lib/deal-rules";
import { formatMoney } from "@/lib/money";
import { memberHistory, TAGS, type Tag } from "@/lib/member-log";
import { memberReportHistory } from "@/lib/moderation";
import { CaseList } from "../../reports/case-list";
import { StaffForm } from "../../staff-form";

export const metadata = { title: "Staff: member" };

const TZ = "America/Chicago";
const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" });
const when = (d: Date) => d.toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export default async function StaffMemberPage({ params }: PageProps<"/admin/members/[id]">) {
  const { id } = await params;
  await requireAdmin(`/admin/members/${id}`);
  const m = await getMember(decodeURIComponent(id));
  if (!m) notFound();
  const u = m.user;
  const [reports, history] = await Promise.all([memberReportHistory(u.id), memberHistory(u.id)]);
  const counted = history.filter((h) => h.mark);
  const marks = counted.length;
  const tally = Object.fromEntries(TAGS.map((t) => [t, counted.filter((h) => h.tag === t).length])) as Record<Tag, number>;
  const staff = Boolean(await staffRoleOf(u));
  const owed = m.charges
    .filter((c) => !c.settledAt && !c.waivedAt)
    .reduce((sum, c) => sum + c.amountCents - c.collectedCents, 0);
  return (
    <>
      <Link href="/admin/members" className="who">← Members</Link>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>{u.name}</h1>
          <p className="sub">
            {u.email} {u.emailVerified ? "(confirmed)" : "(not confirmed)"} · joined {day(u.createdAt)}
            {staff && " · staff"} · payouts {u.payoutsEnabled ? "set up" : "not set up"}
            {u.suspendedAt && <> · <b>suspended {day(u.suspendedAt)}</b></>}
          </p>
        </div>
      </div>
      <div className="case">
        <section style={{ display: "grid", gap: 24, alignContent: "start" }}>
          <div>
            <h2 style={{ marginBottom: 12 }}>Reports about {u.name} ({reports.against.length})</h2>
            <p className="who" style={{ marginTop: 0 }}>
              Reports {u.name} filed: {reports.filed.total} ({reports.filed.upheld} upheld, {reports.filed.dismissed} dismissed)
            </p>
            <CaseList rows={reports.against} empty="None." />
          </div>
          <div id="history">
            <h2 style={{ marginBottom: 12 }}>History</h2>
            <p className="who" style={{ marginTop: 0 }}>
              {marks === 0
                ? "Nothing on record against them."
                : `${marks} on record against them: ${TAGS.filter((t) => tally[t]).map((t) => `${tally[t]} ${t.toLowerCase()}${tally[t] === 1 ? "" : "s"}`).join(", ")}.`}{" "}
              Newest first, Central time.
            </p>
            <div className="tblwrap">
              <table className="ledger">
                <tbody>
                  {history.map((h, i) => (
                    <tr key={i}>
                      <td>
                        <div className="who">
                          {when(h.at)}
                          {h.tag && <> <span className={h.mark ? "badge bad" : "badge"}>{h.tag}</span></>}
                        </div>
                        {h.href ? <Link href={h.href}>{h.text}</Link> : h.text}
                        {h.note && <div className="who">{h.note}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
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
          {m.charges.length > 0 && (
            <div className="panel">
              <b>Cancellation fees</b>
              <p className="note">
                {owed ? `Owes ${formatMoney(owed)}, taken out of their next payouts.` : "Nothing owed right now."}
              </p>
              {m.charges.map((c) => {
                const left = c.amountCents - c.collectedCents;
                const state = c.waivedAt ? "waived" : c.settledAt ? "paid" : `${formatMoney(left)} left`;
                return (
                  <div key={c.id} style={{ display: "grid", gap: 6, marginTop: 10 }}>
                    <div className="who">
                      <Link href={`/admin/deals/${c.dealId}`}>{formatMoney(c.amountCents)}</Link> · {c.reason} · {day(c.createdAt)} · {state}
                    </div>
                    {!c.waivedAt && !c.settledAt && (
                      <StaffForm
                        action={waiveSellerChargeAction}
                        fields={{ chargeId: c.id, memberId: u.id }}
                        label={`Waive the ${formatMoney(left)} left`}
                        danger
                        confirmText={`Waive the ${formatMoney(left)} ${u.name} still owes for this deal?`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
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
