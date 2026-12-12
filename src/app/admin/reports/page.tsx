import { aiBudgetAction, aiModeAction } from "@/app/actions";
import { requireAdmin } from "@/lib/admin";
import { aiStatus, listCases } from "@/lib/moderation";
import { AI_MODE_LABEL, AI_MODES } from "@/lib/moderation-rules";
import { StaffForm } from "../staff-form";
import { CaseList } from "./case-list";

export const metadata = { title: "Staff: reports" };

const usd = (n: number) => `$${n.toFixed(2)}`;

export default async function ReportsPage() {
  const me = await requireAdmin("/admin/reports");
  const owner = me.staffRole === "owner";
  const [{ waiting, aiClosed, decided }, ai] = await Promise.all([listCases(), aiStatus()]);
  return (
    <>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>Reports</h1>
          <p className="sub">
            What members reported and what the AI checker flagged. The AI only sorts: every removal, warning and
            suspension is a staff decision.
          </p>
        </div>
      </div>

      {/* The AI switch and budget are settings: owners only. */}
      {owner && <div className="two" style={{ marginBottom: 32, gap: 16 }}>
        <section className="panel" style={{ display: "grid", gap: 10 }}>
          <b>AI switch</b>
          <div className="who">
            Running now: <b>{AI_MODE_LABEL[ai.running]}</b>
            {ai.why && <> · {ai.why}</>}
          </div>
          <StaffForm
            action={aiModeAction}
            fields={{}}
            choices={{
              name: "mode",
              legend: "Which AI sorts reports and checks new posts and chat photos",
              options: AI_MODES.map((m) => ({ value: m, label: AI_MODE_LABEL[m] })),
              defaultValue: ai.chosen,
            }}
            label="Save AI switch"
          />
        </section>
        <section className="panel" style={{ display: "grid", gap: 10 }}>
          <b>Monthly AI budget</b>
          <div className="who">
            Spent this month: <b>{usd(ai.spentThisMonthUsd)}</b>
            {ai.budgetUsd !== null ? <> of {usd(ai.budgetUsd)} cap</> : " · no cap"}
          </div>
          <p className="who" style={{ margin: 0 }}>
            At 80% of the cap the AI drops to Haiku. At 100% it turns off until the 1st, and reports go straight to
            staff. Staff get an email each time. Leave blank for no cap.
          </p>
          <StaffForm
            action={aiBudgetAction}
            fields={{}}
            text={{ name: "budget", label: "Cap in dollars per month", short: true, optional: true, defaultValue: ai.budgetUsd?.toString() ?? "" }}
            label="Save budget"
          />
        </section>
      </div>}

      <h2 style={{ marginBottom: 12 }}>Waiting for staff ({waiting.length})</h2>
      <CaseList rows={waiting} empty="Nothing waiting. 🎉" />

      <h2 style={{ margin: "32px 0 12px" }}>Closed by the AI (last 50)</h2>
      <p className="who" style={{ marginTop: 0 }}>Reports the AI judged mistaken or spiteful. Open one and reopen it if the AI got it wrong.</p>
      <CaseList rows={aiClosed} empty="None yet." />

      <h2 style={{ margin: "32px 0 12px" }}>Decided by staff (last 50)</h2>
      <CaseList rows={decided} empty="None yet." />
    </>
  );
}
