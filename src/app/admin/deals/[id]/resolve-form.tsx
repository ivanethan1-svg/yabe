"use client";

import { useActionState, useState } from "react";
import { resolveDisputeAction, type FormState } from "@/app/actions";

const radio = { width: "auto", minHeight: 0, marginTop: 4 } as const;
const row = { display: "flex", gap: 8, alignItems: "start", fontWeight: 400 } as const;

export function ResolveForm({ dealId, payout, refund, price, sellerName, buyerName, canReturn }: {
  dealId: string;
  payout: string;
  refund: string;
  price: string;
  sellerName: string;
  buyerName: string;
  /** Shipped items can be sent back; local pickups can't. */
  canReturn: boolean;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(resolveDisputeAction, {});
  const v = state.values ?? {};
  const [choice, setChoice] = useState(v.decision ?? "");
  return (
    <form
      className="f"
      action={action}
      onSubmit={(e) => {
        const f = new FormData(e.currentTarget);
        const text =
          choice === "buyer"
            ? `Refund ${refund} to ${buyerName}? They keep the item.`
            : choice === "partial"
              ? `Refund $${f.get("refund")} to ${buyerName} and pay ${sellerName} the rest?`
              : choice === "return"
                ? `Buy a return label and refund ${buyerName} once ${sellerName} has it back?`
                : `Send ${payout} to ${sellerName}?`;
        if (!window.confirm(`${text} This can't be undone.`)) e.preventDefault();
      }}
    >
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="dealId" value={dealId} />
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }} onChange={(e) => {
          const t = e.target as unknown as HTMLInputElement;
          if (t.name === "decision") setChoice(t.value);
        }}>
        <legend style={{ fontWeight: 700, marginBottom: 6 }}>Decision</legend>
        <label style={row}>
          <input type="radio" name="decision" value="seller" required defaultChecked={v.decision === "seller"} style={radio} />
          <span><b>Pay the seller</b>: {sellerName} gets {payout}. The item was as described, or the buyer is at fault.</span>
        </label>
        {canReturn && (
          <label style={row}>
            <input type="radio" name="decision" value="return" required defaultChecked={v.decision === "return"} style={radio} />
            <span>
              <b>Return, then refund</b>: {buyerName} gets a prepaid label, sends it back, and is refunded when tracking shows {sellerName} has it.
            </span>
          </label>
        )}
        {choice === "return" && (
          <div style={{ display: "grid", gap: 6, marginLeft: 24 }}>
            <label style={row}>
              <input type="radio" name="returnPaidBy" value="seller" required defaultChecked={v.returnPaidBy === "seller"} style={radio} />
              <span>Seller at fault: {buyerName} gets all {refund} back. {sellerName} pays back Yabe&apos;s labels and card fee from their next payouts.</span>
            </label>
            <label style={row}>
              <input type="radio" name="returnPaidBy" value="buyer" required defaultChecked={v.returnPaidBy === "buyer"} style={radio} />
              <span>Buyer&apos;s choice or fault: {buyerName} gets the {price} item price back minus the return label. Shipping and the protection fee aren&apos;t refunded.</span>
            </label>
          </div>
        )}
        <label style={row}>
          <input type="radio" name="decision" value="partial" required defaultChecked={v.decision === "partial"} style={radio} />
          <span><b>Partial refund</b>: {buyerName} keeps it and gets some money back; {sellerName} is paid on the lower price.</span>
        </label>
        {choice === "partial" && (
          <label style={{ marginLeft: 24 }}>
            Refund amount in dollars (less than {price})
            <input name="refund" inputMode="decimal" required defaultValue={v.refund} placeholder="40" />
          </label>
        )}
        <label style={row}>
          <input type="radio" name="decision" value="buyer" required defaultChecked={v.decision === "buyer"} style={radio} />
          <span><b>Full refund, buyer keeps it</b>: {buyerName} gets back {refund}. For items that never arrived or aren&apos;t worth sending back.</span>
        </label>
        {choice === "buyer" && (
          <div style={{ display: "grid", gap: 6, marginLeft: 24 }}>
            <label style={row}>
              <input type="radio" name="fault" value="seller" required defaultChecked={v.fault === "seller"} style={radio} />
              <span>Seller at fault (fake, wrong item, not as described): {sellerName} pays back Yabe&apos;s label and card fee from their next payouts.</span>
            </label>
            <label style={row}>
              <input type="radio" name="fault" value="none" required defaultChecked={v.fault === "none"} style={radio} />
              <span>No one&apos;s fault (lost by the carrier): Yabe covers its costs. File a claim with the carrier.</span>
            </label>
          </div>
        )}
      </fieldset>
      <label>
        Explanation (both sides see this in the chat and by email)
        <textarea name="explanation" rows={4} required minLength={10} maxLength={1000} defaultValue={v.explanation} />
      </label>
      <button className="btn wide" disabled={pending}>{pending ? "Settling…" : "Settle this problem"}</button>
    </form>
  );
}
