"use client";

import { useActionState } from "react";
import { resolveDisputeAction, type FormState } from "@/app/actions";

export function ResolveForm({ dealId, payout, refund, sellerName, buyerName }: {
  dealId: string;
  payout: string;
  refund: string;
  sellerName: string;
  buyerName: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(resolveDisputeAction, {});
  const v = state.values ?? {};
  return (
    <form
      className="f"
      action={action}
      onSubmit={(e) => {
        const choice = new FormData(e.currentTarget).get("decision");
        const text = choice === "buyer" ? `Refund ${refund} to ${buyerName}?` : `Send ${payout} to ${sellerName}?`;
        if (!window.confirm(`${text} This can't be undone.`)) e.preventDefault();
      }}
    >
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="dealId" value={dealId} />
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
        <legend style={{ fontWeight: 700, marginBottom: 6 }}>Decision</legend>
        <label style={{ display: "flex", gap: 8, alignItems: "start", fontWeight: 400 }}>
          <input type="radio" name="decision" value="seller" required defaultChecked={v.decision === "seller"} style={{ width: "auto", minHeight: 0, marginTop: 4 }} />
          <span><b>Pay the seller</b>: {sellerName} gets {payout}. The item was as described, or the buyer is at fault.</span>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "start", fontWeight: 400 }}>
          <input type="radio" name="decision" value="buyer" required defaultChecked={v.decision === "buyer"} style={{ width: "auto", minHeight: 0, marginTop: 4 }} />
          <span><b>Refund the buyer</b>: {buyerName} gets back everything they paid, {refund}. If a return is needed, wait until the seller has the item back.</span>
        </label>
      </fieldset>
      <label>
        Explanation (both sides see this in the chat and by email)
        <textarea name="explanation" rows={4} required minLength={10} maxLength={1000} defaultValue={v.explanation} />
      </label>
      <button className="btn wide" disabled={pending}>{pending ? "Settling…" : "Settle this problem"}</button>
    </form>
  );
}
