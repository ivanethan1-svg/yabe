import Link from "next/link";
import { notFound } from "next/navigation";
import {
  dismissCaseAction,
  removeCaseListingAction,
  reopenCaseAction,
  suspendCaseMemberAction,
  warnCaseMemberAction,
} from "@/app/actions";
import { ActionButton } from "@/components/action-button";
import { requireAdmin } from "@/lib/admin";
import { getCase } from "@/lib/moderation";
import { formatMoney } from "@/lib/money";
import { REPORT_REASONS, type ReportReason } from "@/lib/rules";
import { StaffForm } from "../../staff-form";
import { DECISION_LABEL, UrgentTag } from "../case-list";

export const metadata = { title: "Staff: report" };

const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" });

const VERDICT: Record<string, string> = {
  violation: "Breaks the rules",
  possible: "Might break the rules",
  fine: "Nothing wrong",
  abusive_report: "Report looks false or spiteful",
};

export default async function CasePage({ params }: PageProps<"/admin/reports/[id]">) {
  const { id } = await params;
  const me = await requireAdmin(`/admin/reports/${id}`);
  const k = await getCase(id);
  if (!k) notFound();
  const c = k.case;
  const open = c.status === "new" || c.status === "escalated";
  const aboutMe = c.subjectUserId === me.id;
  const heldPost = c.targetType === "listing" && k.listing?.screening === "held" && k.listing.status === "open";

  return (
    <>
      <Link href="/admin/reports" className="who">← Reports</Link>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>
            {c.urgent && open && <UrgentTag />}
            {c.targetType === "listing" ? "Reported wanted post" : c.targetType === "member" ? "Reported member" : "Reported chat message"}
          </h1>
          <p className="sub">
            {c.source === "screening" ? "Flagged by the AI checker" : `${k.reports.length} ${k.reports.length === 1 ? "report" : "reports"}`} · opened {when(c.createdAt)} ·{" "}
            {open
              ? c.status === "new" ? "waiting for staff (not sorted by the AI)" : "waiting for staff"
              : `${c.dismissedByAi ? "closed by the AI" : `closed: ${DECISION_LABEL[c.decision ?? ""] ?? c.decision}`}${c.decidedAt ? ` ${when(c.decidedAt)}` : ""}`}
          </p>
        </div>
      </div>

      <div className="case">
        <section style={{ display: "grid", gap: 24, alignContent: "start" }}>
          <div className="panel" style={{ display: "grid", gap: 6 }}>
            <b>What the AI thinks</b>
            {c.aiVerdict ? (
              <>
                <div>{VERDICT[c.aiVerdict] ?? c.aiVerdict}{c.aiCategory && c.aiCategory !== "none" ? ` · ${c.aiCategory.replace(/_/g, " ")}` : ""}</div>
                <div className="who">{c.aiReason}</div>
                <div className="who">Checked by {c.aiModel}</div>
              </>
            ) : (
              <div className="who">{c.aiReason ?? "The AI didn't look at this (it was switched off). Staff decide."}</div>
            )}
          </div>

          <div className="panel" style={{ display: "grid", gap: 6 }}>
            <b>What was reported</b>
            {k.listing && (
              <>
                <div>
                  <Link href={`/listings/${k.listing.id}`}>{k.listing.title}</Link> · {k.listing.category} · {formatMoney(k.listing.priceCents)}
                </div>
                <div className="who">{k.listing.details ?? "No extra details."}</div>
                <div className="who">
                  Listing is {k.listing.status}
                  {k.listing.screening === "held" && k.listing.status === "open" && " · held off the board until staff decide"}
                </div>
              </>
            )}
            {k.message && (
              <>
                {k.message.hasPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element -- private photo served by our own route
                  <a href={`/api/photos/${k.message.id}`} target="_blank" rel="noreferrer"><img src={`/api/photos/${k.message.id}`} alt="Reported photo" style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 8 }} /></a>
                ) : (
                  <div>&ldquo;{k.message.body}&rdquo;</div>
                )}
                <div className="who">Sent {when(k.message.createdAt)}</div>
              </>
            )}
            {k.subject && (
              <div className="who">
                Member: <Link href={`/admin/members/${encodeURIComponent(k.subject.id)}`}>{k.subject.name}</Link> ({k.subject.email})
                {k.subject.suspendedAt && " · suspended"}
              </div>
            )}
            {c.dealId && <Link href={`/admin/deals/${c.dealId}`} className="who">Open the deal (chat, money, cancel and refund)</Link>}
          </div>

          {k.reports.length > 0 && (
            <div>
              <h2 style={{ marginBottom: 12 }}>Reports</h2>
              <div className="list">
                {k.reports.map((r) => (
                  <div key={r.id} className="row" style={{ gridTemplateColumns: "1fr" }}>
                    <div>
                      <h3>{REPORT_REASONS[r.reason as ReportReason] ?? r.reason}</h3>
                      <div className="who">
                        From <Link href={`/admin/members/${encodeURIComponent(r.reporterId)}`}>{r.reporterName}</Link> · {when(r.createdAt)} · account{" "}
                        {r.record.ageDays} days old · past reports: {r.record.upheld} upheld, {r.record.dismissed} dismissed
                      </div>
                      {r.note && <div style={{ marginTop: 4 }}>&ldquo;{r.note}&rdquo;</div>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {k.log.length > 0 && (
            <div>
              <h2 style={{ marginBottom: 12 }}>History</h2>
              <ul className="log">
                {k.log.map(({ l, staffName }) => (
                  <li key={l.id}>{when(l.createdAt)} · {staffName ?? "Yabe"}: {l.detail}</li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <aside className="panel" style={{ display: "grid", gap: 16, alignContent: "start" }}>
          <b>Decide</b>
          {aboutMe ? (
            <p className="who">This case is about you. Another staff member has to decide it.</p>
          ) : open ? (
            <>
              <StaffForm
                action={dismissCaseAction}
                fields={{ caseId: c.id }}
                text={{ name: "note", label: "Why nothing needs doing (for the history)", rows: 2 }}
                label={heldPost ? "Nothing wrong: publish the post" : "Dismiss: nothing wrong"}
              />
              {k.listing && k.listing.status === "open" && (
                <StaffForm
                  action={removeCaseListingAction}
                  fields={{ caseId: c.id }}
                  text={{ name: "note", label: "Why the post is coming down (emailed to the buyer)", rows: 2 }}
                  label="Remove the post"
                  danger
                  confirmText="Take this post off Yabe?"
                />
              )}
              {k.subject && (
                <StaffForm
                  action={warnCaseMemberAction}
                  fields={{ caseId: c.id }}
                  text={{ name: "note", label: `Warning to ${k.subject.name} (emailed to them)`, rows: 3 }}
                  label="Warn the member"
                />
              )}
              {k.subject && !k.subject.suspendedAt && (
                <StaffForm
                  action={suspendCaseMemberAction}
                  fields={{ caseId: c.id }}
                  text={{ name: "note", label: "Why (for the history)", rows: 2 }}
                  label="Suspend the member"
                  danger
                  confirmText={`Suspend ${k.subject.name}? They're signed out and their open posts come down. Deals already under way are left for you to end one by one.`}
                />
              )}
              <p className="who" style={{ margin: 0 }}>
                Something illegal involving a child: don&apos;t delete anything. Suspend the member and contact Yabe&apos;s lawyer
                the same day, because US law requires a report to NCMEC.
              </p>
            </>
          ) : (
            <>
              <p className="who" style={{ margin: 0 }}>
                {c.dismissedByAi ? "The AI closed this. If it got it wrong, reopen it." : `Closed: ${DECISION_LABEL[c.decision ?? ""] ?? c.decision}.`}
                {c.decisionNote && <> &ldquo;{c.decisionNote}&rdquo;</>}
              </p>
              <ActionButton action={reopenCaseAction} fields={{ caseId: c.id }} label="Reopen" className="btn ghost wide" />
            </>
          )}
        </aside>
      </div>
    </>
  );
}
