import Link from "next/link";
import type { moderationNumbers, PeriodNumbers } from "@/lib/moderation";
import { AI_MODE_LABEL } from "@/lib/moderation-rules";

// Rows marked `ai` only mean something while the AI checker runs (or ran this month).
const ROWS: { label: string; get: (p: PeriodNumbers) => string; ai?: boolean }[] = [
  { label: "Reports filed", get: (p) => String(p.reports) },
  { label: "Closed by the AI (mistaken or spiteful reports)", get: (p) => String(p.aiDismissed), ai: true },
  { label: "Sent to staff by the AI", get: (p) => String(p.aiEscalated), ai: true },
  { label: "Acted on by staff (removed, warned, suspended)", get: (p) => String(p.actioned) },
  { label: "New posts the AI held for review", get: (p) => String(p.postsHeld), ai: true },
  { label: "AI checks run", get: (p) => String(p.aiChecks), ai: true },
  { label: "AI cost", get: (p) => `$${p.aiCostUsd.toFixed(2)}`, ai: true },
  { label: "Staff overrode the AI", get: (p) => String(p.overrides), ai: true },
];

/** The reports and AI screening block of the staff overview. */
export function ModerationNumbers({ n }: { n: Awaited<ReturnType<typeof moderationNumbers>> }) {
  // With the AI off and nothing checked this month, six rows of zeros would bury the two that matter.
  const aiUsed = n.ai.running !== "off" || n.month.aiChecks > 0 || n.month.aiCostUsd > 0;
  const rows = ROWS.filter((r) => aiUsed || !r.ai);
  return (
    <>
      <div className="sec">
        <h2>{aiUsed ? "Member reports and AI screening" : "Member reports"}</h2>
        <Link href="/admin/reports">Open reports ({n.waiting} waiting) →</Link>
      </div>
      <p className="who" style={{ margin: "0 0 10px" }}>
        AI: <b>{AI_MODE_LABEL[n.ai.running]}</b>
        {n.ai.why && <> · {n.ai.why}</>}
        {n.ai.budgetUsd !== null && <> · ${n.ai.spentThisMonthUsd.toFixed(2)} of ${n.ai.budgetUsd.toFixed(2)} monthly budget used</>}
      </p>
      <div className="tblwrap">
        <table className="ledger figs">
          <thead>
            <tr>
              <th></th>
              <th className="n">Today</th>
              <th className="n">7 days</th>
              <th className="n">This month</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                <td className="n">{r.get(n.today)}</td>
                <td className="n">{r.get(n.week)}</td>
                <td className="n">{r.get(n.month)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine">
        {n.reasons.length > 0 && <>This month by reason: {n.reasons.map((r) => `${r.label} ${r.n}`).join(" · ")}. </>}
Today and this month run from midnight Central, so this month is the month so far. The 7 days include today.
      </p>
    </>
  );
}
