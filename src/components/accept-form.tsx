"use client";

import { useActionState } from "react";
import { acceptListingAction, type FormState } from "@/app/actions";

/** "Accept" with the seller's ship-from ZIP, which sets the shipping quote. */
export function AcceptForm(props: { listingId: string; priceLabel: string; defaultZip: string; pickup: boolean }) {
  const [state, run, pending] = useActionState<FormState, FormData>(acceptListingAction, {});
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="listingId" value={props.listingId} />
      <label>
        {props.pickup ? "Your ZIP code (pickup must be local)" : "You ship from ZIP code"}
        <input
          name="shipFromZip"
          required
          inputMode="numeric"
          maxLength={5}
          pattern="\d{5}"
          autoComplete="postal-code"
          defaultValue={state.values?.shipFromZip ?? props.defaultZip}
        />
      </label>
      <button className="btn wide" disabled={pending}>{pending ? "Opening the chat…" : `Accept at ${props.priceLabel}`}</button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}
