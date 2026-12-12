"use client";

import { useActionState } from "react";
import { inviteStaffAction } from "@/app/actions";

type Level = { value: string; label: string; can: string };

/** Owners type an email, pick a level, and Yabe emails the invite. */
export function InviteForm({ levels }: { levels: Level[] }) {
  const [state, run, pending] = useActionState(inviteStaffAction, {});
  const v = state.values ?? {};
  return (
    <form className="f" action={run} key={state.done}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      {state.done && <p className="note" role="status">Invite sent to {state.done}.</p>}
      <label>
        Their email
        <input name="email" type="email" required maxLength={200} autoComplete="off" defaultValue={v.email} />
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
        <legend style={{ fontWeight: 700, marginBottom: 4 }}>Access level</legend>
        {levels.map((l) => (
          <label key={l.value} style={{ display: "flex", gap: 8, alignItems: "start", fontWeight: 400 }}>
            <input type="radio" name="role" value={l.value} required defaultChecked={(v.role ?? "support") === l.value} style={{ width: "auto", minHeight: 0, marginTop: 4 }} />
            <span>
              <b>{l.label}</b>
              <span className="who" style={{ display: "block" }}>{l.can}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <button className="btn wide" disabled={pending}>{pending ? "One moment…" : "Send invite"}</button>
    </form>
  );
}
