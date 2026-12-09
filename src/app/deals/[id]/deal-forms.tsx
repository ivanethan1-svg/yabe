"use client";

import { useActionState, useState } from "react";
import { markShippedAction, reportProblemAction, type FormState } from "@/app/actions";

export function ShipForm({ dealId }: { dealId: string }) {
  const [state, run, pending] = useActionState<FormState, FormData>(markShippedAction, {});
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="dealId" value={dealId} />
      <div className="two" style={{ gap: 10 }}>
        <label>
          Carrier
          <select name="carrier" defaultValue={state.values?.carrier ?? "USPS"}>
            <option>USPS</option>
            <option>UPS</option>
            <option>FedEx</option>
            <option>DHL</option>
          </select>
        </label>
        <label>
          Tracking number
          <input name="trackingNumber" required autoComplete="off" defaultValue={state.values?.trackingNumber} />
        </label>
      </div>
      <button className="btn wide" disabled={pending}>{pending ? "Saving…" : "Mark as shipped"}</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}

export function ProblemForm({ dealId }: { dealId: string }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState<FormState, FormData>(reportProblemAction, {});
  if (!open) {
    return (
      <button className="btn ghost wide" onClick={() => setOpen(true)}>
        Report a problem
      </button>
    );
  }
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="dealId" value={dealId} />
      <label>
        What&apos;s wrong?
        <textarea name="reason" rows={3} required minLength={10} maxLength={1000} placeholder="e.g. The left shoe has a scuff that wasn't in the photos." />
      </label>
      <p className="who" style={{ margin: 0 }}>
        The money stays on hold while Yabe reviews the chat and photos. Add photos of the problem in the chat.
      </p>
      <button className="btn wide" disabled={pending}>{pending ? "Sending…" : "Report the problem"}</button>
      <button type="button" className="btn ghost wide" onClick={() => setOpen(false)}>Never mind</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}
