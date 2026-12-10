import Link from "next/link";
import { moderationNumbers, type PeriodNumbers } from "@/lib/moderation";
import { AI_MODE_LABEL } from "@/lib/moderation-rules";

const ROWS: { label: string; get: (p: PeriodNumbers) => string }[] = [
  { label: "Reports filed", get: (p) => String(p.reports) },
  { label: "Closed by the AI (mistaken or spiteful reports)", get: (p) => String(p.aiDismissed) },
  { label: "Sent to staff by the AI", get: (p) => String(p.aiEscalated) },
  { label: "Acted on by staff (removed, warned, suspended)", get: (p) => String(p.actioned) },
  { label: "New posts the AI held for review", get: (p) => String(p.postsHeld) },
  { label: "AI checks run", get: (p) => String(p.aiChecks) },
  { label: "AI cost", get: (p) => `$${p.aiCostUsd.toFixed(2)}` },
  { label: "Staff overrode the AI", get: (p) => String(p.overrides) },
];

const cell = { padding: "6px 10px", borderBottom: "1px solid var(--line)", textAlign: "right" as const };

/** The reports and AI screening block of the staff dashboard. */
export async function ModerationNumbers() {
  const n = await moderationNumbers();
  const hours = n.oldestWaitingHours;
  return (
    <section className="panel" style={{ display: "grid", gap: 10, marginBottom: 32 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0 }}>Reports and AI screening</h2>
        <Link href="/admin/reports" className="btn">Open reports ({n.waiting} waiting)</Link>
      </div>
      <div className="who">
        AI: <b>{AI_MODE_LABEL[n.ai.running]}</b>
        {n.ai.why && <> · {n.ai.why}</>}
        {n.ai.budgetUsd !== null && <> · ${n.ai.spentThisMonthUsd.toFixed(2)} of ${n.ai.budgetUsd.toFixed(2)} monthly budget used</>}
        {hours !== null && <> · oldest waiting case: {hours < 1 ? "under an hour" : hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} days`} old</>}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...cell, textAlign: "left" }}></th>
              <th style={cell}>Today</th>
              <th style={cell}>Last 7 days</th>
              <th style={cell}>This month</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.label}>
                <td style={{ ...cell, textAlign: "left" }}>{r.label}</td>
                <td style={cell}>{r.get(n.today)}</td>
                <td style={cell}>{r.get(n.week)}</td>
                <td style={cell}>{r.get(n.month)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {n.reasons.length > 0 && <div className="who">This month by reason: {n.reasons.map((r) => `${r.label} ${r.n}`).join(" · ")}</div>}
      <div className="who">Days and months in Central time.</div>
    </section>
  );
}
