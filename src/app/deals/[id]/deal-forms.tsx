"use client";

import { useActionState, useState } from "react";
import { buyLabelAction, counterAction, handOverAction, handOverNoCodeAction, markShippedAction, reportProblemAction, reportReturnProblemAction, type FormState } from "@/app/actions";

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

/**
 * Local pickup: the seller types the 4-digit code the buyer shows them at the hand-over.
 * `late` is after the seller already marked it handed over without a code.
 */
export function PickupCodeForm({ dealId, buyerName, late = false }: { dealId: string; buyerName: string; late?: boolean }) {
  const [state, run, pending] = useActionState<FormState, FormData>(handOverAction, {});
  const [noCode, runNoCode, pendingNoCode] = useActionState<FormState, FormData>(handOverNoCodeAction, {});
  const [stuck, setStuck] = useState(false);
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <form action={run} style={{ display: "grid", gap: 10 }}>
        <input type="hidden" name="dealId" value={dealId} />
        <label>
          {buyerName}&apos;s pickup code
          <input name="code" required inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" placeholder="4 digits" />
        </label>
        <button className="btn wide" disabled={pending}>{pending ? "Checking…" : "Confirm the hand-over"}</button>
        <small className="who">
          When you hand the item over, ask {buyerName} for the code on their deal page. It proves they got it, and starts your payout clock.
        </small>
        {state.error && <p className="alert" role="alert">{state.error}</p>}
      </form>
      {!late &&
        (stuck ? (
          <form action={runNoCode} style={{ display: "grid", gap: 8 }}>
            <input type="hidden" name="dealId" value={dealId} />
            <small className="who">
              Without the code, {buyerName} has to confirm the pickup on their side. If they don&apos;t within 3 days, Yabe staff review the deal
              before anyone is paid, so keep proof of the hand-over (a photo, your messages).
            </small>
            <button className="btn ghost wide" disabled={pendingNoCode}>{pendingNoCode ? "Saving…" : "I handed it over without the code"}</button>
            {noCode.error && <p className="alert" role="alert">{noCode.error}</p>}
          </form>
        ) : (
          <button type="button" className="linkish" onClick={() => setStuck(true)}>{buyerName} can&apos;t find their code</button>
        ))}
    </div>
  );
}

/** The buyer reports a problem with the item, or (`isReturn`) the seller with a return that came back. */
export function ProblemForm({ dealId, isReturn = false }: { dealId: string; isReturn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState<FormState, FormData>(isReturn ? reportReturnProblemAction : reportProblemAction, {});
  const [kind, setKind] = useState<"not_as_described" | "not_received">("not_as_described");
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
      {!isReturn && (
        <fieldset className="print-choice">
          <label>
            <input type="radio" name="kind" value="not_as_described" checked={kind === "not_as_described"} onChange={() => setKind("not_as_described")} />
            <span>It&apos;s not as described, or it&apos;s damaged</span>
          </label>
          <label>
            <input type="radio" name="kind" value="not_received" checked={kind === "not_received"} onChange={() => setKind("not_received")} />
            <span>I didn&apos;t get it</span>
          </label>
        </fieldset>
      )}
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
          : kind === "not_as_described"
            ? "First send a photo of the problem in the chat (the photo button under the messages). Yabe can't take a report like this without one. The money stays on hold while Yabe reviews it."
            : "The money stays on hold while Yabe reviews the chat, photos and tracking."}
      </p>
      <button className="btn wide" disabled={pending}>{pending ? "Sending…" : "Report the problem"}</button>
      <button type="button" className="btn ghost wide" onClick={() => setOpen(false)}>Never mind</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}

type Addr = { name: string; street1: string; street2?: string; city: string; state: string; zip: string; phone?: string };

type Box = { lb: number; inches: [number, number, number] };
type Print = "paper" | "label_printer" | "qr";

const PRINTS: { value: Print; label: string; hint: string }[] = [
  { value: "paper", label: "Regular printer", hint: "8.5×11 paper. Cut out the label and tape it on." },
  { value: "label_printer", label: "Label printer", hint: "4×6 sticker for a thermal label printer." },
  { value: "qr", label: "No printer", hint: "Get a QR code. The Post Office prints the label for you." },
];

/**
 * Seller buys Yabe's prepaid label: where it ships from, the box it goes in,
 * and how they'll print it. Saved answers are filled in and folded away.
 */
export function LabelForm({
  dealId,
  saved,
  savedPrint,
  box,
  signature,
}: {
  dealId: string;
  saved: Addr | null;
  savedPrint: Print | null;
  box: Box;
  signature: boolean;
}) {
  const [state, run, pending] = useActionState<FormState, FormData>(buyLabelAction, {});
  const v = { ...saved, ...state.values } as Partial<Record<string, string>>;
  const [editFrom, setEditFrom] = useState(!saved?.phone);
  const [editBox, setEditBox] = useState(state.values?.boxChanged === "1");
  const [print, setPrint] = useState<Print>((state.values?.print as Print) ?? savedPrint ?? "paper");
  const hidden = (name: keyof Addr) => <input type="hidden" name={name} value={v[name] ?? ""} />;
  return (
    <form action={run} style={{ display: "grid", gap: 12 }}>
      <input type="hidden" name="dealId" value={dealId} />

      <b>1. Ship from</b>
      {editFrom ? (
        <>
          <label>Name<input name="name" required autoComplete="name" defaultValue={v.name} /></label>
          <label>Street<input name="street1" required autoComplete="address-line1" defaultValue={v.street1} /></label>
          <label>Apt, suite (optional)<input name="street2" autoComplete="address-line2" defaultValue={v.street2} /></label>
          <div className="two" style={{ gap: 10, gridTemplateColumns: "2fr 1fr 1.4fr" }}>
            <label>City<input name="city" required autoComplete="address-level2" defaultValue={v.city} /></label>
            <label>State<input name="state" required maxLength={2} autoComplete="address-level1" defaultValue={v.state} /></label>
            <label>ZIP<input name="zip" required maxLength={5} inputMode="numeric" autoComplete="postal-code" defaultValue={v.zip} /></label>
          </div>
          <label>Phone (USPS requires it)<input name="phone" required type="tel" autoComplete="tel" defaultValue={v.phone} /></label>
        </>
      ) : (
        <div className="who" style={{ display: "grid", gap: 4 }}>
          <span>
            {v.name}, {v.street1}
            {v.street2 ? `, ${v.street2}` : ""}, {v.city}, {v.state} {v.zip}
          </span>
          <button type="button" className="linkish" onClick={() => setEditFrom(true)}>Change</button>
          {hidden("name")}
          {hidden("street1")}
          {hidden("street2")}
          {hidden("city")}
          {hidden("state")}
          {hidden("zip")}
          {hidden("phone")}
        </div>
      )}

      <b>2. Your box</b>
      {editBox ? (
        <>
          <input type="hidden" name="boxChanged" value="1" />
          <div className="two" style={{ gap: 10, gridTemplateColumns: "repeat(4, 1fr)" }}>
            <label>Length (in)<input name="length" required inputMode="decimal" defaultValue={state.values?.length ?? box.inches[0]} /></label>
            <label>Width (in)<input name="width" required inputMode="decimal" defaultValue={state.values?.width ?? box.inches[1]} /></label>
            <label>Height (in)<input name="height" required inputMode="decimal" defaultValue={state.values?.height ?? box.inches[2]} /></label>
            <label>Weight (lb)<input name="lb" required inputMode="decimal" defaultValue={state.values?.lb ?? box.lb} /></label>
          </div>
          <small className="who">
            Weigh it packed, and round up. If the label costs more than the buyer paid for shipping, Yabe covers up to $10 extra.
          </small>
          <button type="button" className="linkish" onClick={() => setEditBox(false)}>Use Yabe&apos;s size instead</button>
        </>
      ) : (
        <div className="who" style={{ display: "grid", gap: 4 }}>
          <span>
            Up to {box.inches.join(" × ")} in and {box.lb} lb, packed. A bigger or heavier box can be charged extra by USPS.
          </span>
          <button type="button" className="linkish" onClick={() => setEditBox(true)}>My box is different</button>
        </div>
      )}

      <b>3. How will you print it?</b>
      <fieldset className="print-choice">
        {PRINTS.map((p) => (
          <label key={p.value}>
            <input type="radio" name="print" value={p.value} checked={print === p.value} onChange={() => setPrint(p.value)} />
            <span>
              {p.label} <small className="who">· {p.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>

      <button className="btn wide" disabled={pending}>
        {pending ? "Making the label…" : print === "qr" ? "Get prepaid QR code" : "Get prepaid label"}
      </button>
      <small className="who">
        Free for you: the buyer already paid shipping.{signature ? " A signature will be required on delivery." : ""}
      </small>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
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
