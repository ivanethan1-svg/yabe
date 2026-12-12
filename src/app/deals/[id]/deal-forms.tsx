"use client";

import { useActionState, useState } from "react";
import { buyLabelAction, counterAction, markShippedAction, reportProblemAction, reportReturnProblemAction, type FormState } from "@/app/actions";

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

/** The buyer reports a problem with the item, or (`isReturn`) the seller with a return that came back. */
export function ProblemForm({ dealId, isReturn = false }: { dealId: string; isReturn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState<FormState, FormData>(isReturn ? reportReturnProblemAction : reportProblemAction, {});
  if (!open) {
    return (
      <button className="btn ghost wide" onClick={() => setOpen(true)}>
        {isReturn ? "It's not what I sent" : "Report a problem"}
      </button>
    );
  }
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="dealId" value={dealId} />
      <label>
        What&apos;s wrong?
        <textarea
          name="reason"
          rows={3}
          required
          minLength={10}
          maxLength={1000}
          placeholder={isReturn ? "e.g. The box came back with a different pair inside." : "e.g. The left shoe has a scuff that wasn't in the photos."}
        />
      </label>
      <p className="who" style={{ margin: 0 }}>
        {isReturn
          ? "The buyer's refund waits while Yabe reviews it. Add photos of what came back (and the box and label) in the chat."
          : "The money stays on hold while Yabe reviews the chat and photos. Add photos of the problem in the chat."}
      </p>
      <button className="btn wide" disabled={pending}>{pending ? "Sending…" : "Report the problem"}</button>
      <button type="button" className="btn ghost wide" onClick={() => setOpen(false)}>Never mind</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}

type Addr = { name: string; street1: string; street2?: string; city: string; state: string; zip: string; phone?: string };

/** Seller buys Yabe's prepaid label: confirm the return address, then print. */
export function LabelForm({ dealId, saved, signature }: { dealId: string; saved: Addr | null; signature: boolean }) {
  const [state, run, pending] = useActionState<FormState, FormData>(buyLabelAction, {});
  const [manual, setManual] = useState(false);
  const v = { ...saved, ...state.values } as Partial<Record<keyof Addr, string>>;
  if (manual) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <ShipForm dealId={dealId} />
        <button className="btn ghost wide" onClick={() => setManual(false)}>Use a Yabe prepaid label instead</button>
      </div>
    );
  }
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="dealId" value={dealId} />
      <b>Ship from</b>
      <label>Name<input name="name" required autoComplete="name" defaultValue={v.name} /></label>
      <label>Street<input name="street1" required autoComplete="address-line1" defaultValue={v.street1} /></label>
      <label>Apt, suite (optional)<input name="street2" autoComplete="address-line2" defaultValue={v.street2} /></label>
      <div className="two" style={{ gap: 10, gridTemplateColumns: "2fr 1fr 1.4fr" }}>
        <label>City<input name="city" required autoComplete="address-level2" defaultValue={v.city} /></label>
        <label>State<input name="state" required maxLength={2} autoComplete="address-level1" defaultValue={v.state} /></label>
        <label>ZIP<input name="zip" required maxLength={5} inputMode="numeric" autoComplete="postal-code" defaultValue={v.zip} /></label>
      </div>
      <label>Phone (the carrier requires it)<input name="phone" required type="tel" autoComplete="tel" defaultValue={v.phone} /></label>
      <button className="btn wide" disabled={pending}>{pending ? "Buying the label…" : "Get prepaid label"}</button>
      <small className="who">
        Free for you: the buyer already paid shipping.{signature ? " A signature will be required on delivery." : ""}
      </small>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <button type="button" className="btn ghost wide" onClick={() => setManual(true)}>I&apos;ll ship it myself</button>
    </form>
  );
}

/** Seller proposes a different price. */
export function CounterForm({ dealId, label }: { dealId: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState<FormState, FormData>(counterAction, {});
  if (!open) {
    return (
      <button className="btn ghost wide" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="dealId" value={dealId} />
      <label>
        Your price
        <div className="pin">
          <b>$</b>
          <input name="price" type="number" min={5} step={1} required inputMode="numeric" autoFocus defaultValue={state.values?.price} />
        </div>
      </label>
      <button className="btn wide" disabled={pending}>{pending ? "Sending…" : "Send counter-offer"}</button>
      <button type="button" className="btn ghost wide" onClick={() => setOpen(false)}>Never mind</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}
