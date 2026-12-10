"use client";

import Link from "next/link";
import { useActionState } from "react";
import { reportAction, type FormState } from "@/app/actions";

export function ReportForm(props: { targetType: string; targetId: string; reasons: [string, string][]; back: string }) {
  const [state, run, pending] = useActionState<FormState & { done?: boolean }, FormData>(reportAction, {});
  if (state.done) {
    return (
      <div className="f">
        <p className="banner" role="status">Thanks. Your report is in, and Yabe staff will take it from here.</p>
        <Link href={props.back} className="btn wide">Done</Link>
      </div>
    );
  }
  const v = state.values ?? {};
  return (
    <form className="f" action={run}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="targetType" value={props.targetType} />
      <input type="hidden" name="targetId" value={props.targetId} />
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
        <legend style={{ fontWeight: 700, marginBottom: 4 }}>What&apos;s wrong?</legend>
        {props.reasons.map(([value, label]) => (
          <label key={value} style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 400 }}>
            <input type="radio" name="reason" value={value} required defaultChecked={v.reason === value} style={{ width: "auto", minHeight: 0 }} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <label>
        Anything staff should know? (optional)
        <textarea name="note" rows={3} maxLength={1000} defaultValue={v.note} />
      </label>
      <button className="btn wide" disabled={pending}>{pending ? "Sending…" : "Send report"}</button>
    </form>
  );
}
