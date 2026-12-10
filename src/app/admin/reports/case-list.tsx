import Link from "next/link";
import type { CaseRow } from "@/lib/moderation";

const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" });

export const DECISION_LABEL: Record<string, string> = {
  dismissed: "dismissed",
  removed: "post removed",
  warned: "member warned",
  suspended: "member suspended",
};

const STATUS_LABEL: Record<string, string> = { new: "To sort", escalated: "To review", dismissed: "Dismissed", actioned: "Acted on" };

export function UrgentTag() {
  return (
    <span className="status" style={{ marginRight: 8, background: "#f9bebe", color: "#8a1c1c", verticalAlign: "middle" }}>
      Urgent
    </span>
  );
}

/** A list of report cases for staff. */
export function CaseList({ rows, empty }: { rows: CaseRow[]; empty: string }) {
  if (rows.length === 0) return <div className="empty">{empty}</div>;
  return (
    <div className="list">
      {rows.map((r) => (
        <Link key={r.id} href={`/admin/reports/${r.id}`} className="row" style={{ gridTemplateColumns: "1fr auto" }}>
          <div>
            <h3>
              {r.urgent && r.status !== "dismissed" && r.status !== "actioned" && <UrgentTag />}
              {r.label}
            </h3>
            <div className="who">
              {r.source === "screening" ? "Flagged by the AI checker" : `${r.reports} ${r.reports === 1 ? "report" : "reports"}`} · {when(r.createdAt)}
              {r.status === "new" && " · not sorted by AI"}
              {r.status === "dismissed" && r.dismissedByAi && " · closed by AI"}
              {r.decision && !r.dismissedByAi && ` · ${DECISION_LABEL[r.decision] ?? r.decision}`}
            </div>
            {r.aiReason && <div className="who" style={{ marginTop: 4 }}>AI: {r.aiReason}</div>}
          </div>
          <strong>{STATUS_LABEL[r.status] ?? r.status}</strong>
        </Link>
      ))}
    </div>
  );
}
