"use client";

import { useActionState } from "react";
import { placeBidAction, type FormState } from "@/app/actions";

/** A seller's bid: the price they'll sell for and the ZIP they ship from (which sets shipping). */
export function BidForm(props: {
  listingId: string;
  /** The highest bid allowed right now, in whole dollars. */
  maxDollars: number;
  defaultZip: string;
  pickup: boolean;
  lowering: boolean;
}) {
  const [state, run, pending] = useActionState<FormState & { done?: string }, FormData>(placeBidAction, {});
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <input type="hidden" name="listingId" value={props.listingId} />
      <div className="two">
        <label>
          {props.lowering ? "Your new bid" : "Your bid"}
          <div className="pin">
            <b>$</b>
            <input
              name="price"
              type="number"
              min={5}
              max={props.maxDollars}
              step={1}
              required
              inputMode="numeric"
              placeholder={String(props.maxDollars)}
              defaultValue={state.values?.price}
            />
          </div>
        </label>
        <label>
          {props.pickup ? "Your ZIP (pickup is local)" : "You ship from ZIP"}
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
      </div>
      <button className="btn wide" disabled={pending}>
        {pending ? "Placing your bid…" : props.lowering ? "Lower my bid" : "Place bid"}
      </button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      {state.done && !state.error && <p className="banner" role="status">{state.done}</p>}
    </form>
  );
}
