import { removeStaffAction } from "@/app/actions";
import { requireAdmin } from "@/lib/admin";
import { emailConfigured } from "@/lib/email";
import { listTeam, ROLE_CAN, ROLE_LABEL, type TeamRow } from "@/lib/staff";
import type { StaffRole } from "@/db/schema";
import { StaffForm } from "../staff-form";
import { InviteForm } from "./invite-form";

export const metadata = { title: "Staff: team" };

const STATUS: Record<TeamRow["status"], string> = {
  active: "Active",
  needs_codes: "Joined, hasn't set up sign-in codes yet",
  not_joined: "Invited, hasn't joined yet",
};

// Offered when inviting, least access first.
const LEVELS: StaffRole[] = ["support", "books", "owner"];

/** Owners only: who is on Yabe staff, at what level, and the invite form. */
export default async function TeamPage() {
  const me = await requireAdmin("/admin/team", "owner");
  const team = await listTeam();
  return (
    <>
      <div className="head" style={{ marginTop: 8 }}>
        <div>
          <h1>Team</h1>
          <p className="sub">Who can use the Staff pages and what each person can do. Only owners see this page.</p>
        </div>
      </div>

      <div className="cols">
        <section className="block">
          <div className="sec">
            <h2>On staff ({team.length})</h2>
          </div>
          <div className="list">
            {team.map((t) => (
              <div key={t.email} className="row" style={{ gridTemplateColumns: "1fr auto", alignItems: "center" }}>
                <div>
                  <h3>
                    {t.name ?? t.email}
                    {t.email === me.email.toLowerCase() && " (you)"}
                  </h3>
                  <div className="who">
                    {t.name && <>{t.email} · </>}
                    <b>{ROLE_LABEL[t.role]}</b> · {STATUS[t.status]}
                  </div>
                  {t.fixed && <div className="who">Set in Yabe&apos;s Vercel settings, so this owner can&apos;t be removed here.</div>}
                </div>
                {!t.fixed && t.email !== me.email.toLowerCase() && (
                  <StaffForm
                    action={removeStaffAction}
                    fields={{ email: t.email }}
                    label="Remove"
                    danger
                    confirmText={`Remove ${t.email} from staff? Their staff access ends right away. Their member account stays.`}
                  />
                )}
              </div>
            ))}
          </div>
          <p className="who" style={{ marginTop: 12 }}>
            To change someone&apos;s level, remove them and invite them again at the new level. They keep their account and sign-in codes.
          </p>
        </section>

        <aside>
          <section className="panel">
            <b>Invite someone</b>
            {!emailConfigured() && <p className="alert">Emails are off here, so tell them yourself: they sign up with this email, then open Staff.</p>}
            <InviteForm levels={LEVELS.map((r) => ({ value: r, label: ROLE_LABEL[r], can: ROLE_CAN[r] }))} />
            <p className="who" style={{ margin: 0 }}>
              They get an email with the steps: sign in or sign up with that exact email, confirm it, then set up sign-in codes on their phone.
              Invite only people you trust; give each the lowest level that lets them do their job.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
