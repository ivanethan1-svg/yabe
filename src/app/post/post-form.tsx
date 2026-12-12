"use client";

import { useActionState, useState } from "react";
import { postListing, type FormState } from "@/app/actions";
import { BANNED_ITEMS, BIDDING_DAYS, CATEGORIES, CONDITIONS, PICK_WITHIN_HOURS } from "@/lib/rules";

export function PostForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(postListing, {});
  const v = state.values ?? {};
  const fe = state.fieldErrors ?? {};
  const err = (k: keyof typeof fe) =>
    fe[k] ? <span className="err" id={`${k}-err`}>{fe[k]}</span> : null;
  const inv = (k: keyof typeof fe) =>
    fe[k] ? { "aria-invalid": true, "aria-describedby": `${k}-err` } : {};
  const [mode, setMode] = useState(v.mode === "bids" ? "bids" : "flat");

  return (
    <form className="f" action={action} noValidate>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <fieldset className="modes" style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
        <legend style={{ fontWeight: 600, marginBottom: 6 }}>How do you want to buy?</legend>
        <label className="choice">
          <input type="radio" name="mode" value="flat" checked={mode === "flat"} onChange={() => setMode("flat")} />
          <span><b>Flat price.</b> The first seller to accept your price gets to talk with you.</span>
        </label>
        <label className="choice">
          <input type="radio" name="mode" value="bids" checked={mode === "bids"} onChange={() => setMode("bids")} />
          <span><b>Take bids.</b> Set the most you&apos;ll pay, and sellers bid lower to win you. You pick the bid you want.</span>
        </label>
        {err("mode")}
      </fieldset>
      <label>
        Item
        <input name="title" required maxLength={80} placeholder="e.g. Nike Dunk Low Panda" defaultValue={v.title} {...inv("title")} />
        {err("title")}
      </label>
      <div className="two">
        <label>
          Category
          <select name="category" defaultValue={v.category ?? CATEGORIES[0]} {...inv("category")}>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
          {err("category")}
        </label>
        <label>
          {mode === "bids" ? "Starting price (the most you'll pay)" : "Your price"}
          <div className="pin">
            <b>$</b>
            <input name="price" type="number" min={5} step={1} required inputMode="numeric" placeholder="95" defaultValue={v.price} {...inv("price")} />
          </div>
          {err("price")}
        </label>
      </div>
      {mode === "bids" && (
        <label>
          Bidding runs for
          <select name="biddingDays" defaultValue={v.biddingDays ?? String(BIDDING_DAYS[0])} {...inv("biddingDays")}>
            {[...BIDDING_DAYS].sort((a, b) => a - b).map((d) => (
              <option key={d} value={d}>{d} day{d === 1 ? "" : "s"}</option>
            ))}
          </select>
          <small className="who">You can pick a bid any time, or within {PICK_WITHIN_HOURS} hours after bidding ends.</small>
          {err("biddingDays")}
        </label>
      )}
      <div className="two">
        <label>
          Condition
          <select name="condition" defaultValue={v.condition ?? "Used, good"} {...inv("condition")}>
            {CONDITIONS.map((c) => <option key={c}>{c}</option>)}
          </select>
          {err("condition")}
        </label>
        <label>
          Size (if it matters)
          <input name="size" maxLength={20} placeholder="US 9, M, 26cm" defaultValue={v.size} {...inv("size")} />
          {err("size")}
        </label>
      </div>
      <div className="two">
        <label>
          Brand (optional)
          <input name="brand" maxLength={40} placeholder="Nike, Pokémon, Apple" defaultValue={v.brand} {...inv("brand")} />
          {err("brand")}
        </label>
        <label>
          Ship to ZIP code
          <input name="shipToZip" inputMode="numeric" maxLength={5} placeholder="60614" autoComplete="postal-code" defaultValue={v.shipToZip} {...inv("shipToZip")} />
          {err("shipToZip")}
        </label>
      </div>
      <label>
        Details for sellers
        <textarea name="details" rows={3} maxLength={500} placeholder="Colorway, flaws you can live with, must-haves" defaultValue={v.details} {...inv("details")} />
        {err("details")}
      </label>
      <p className="who" style={{ margin: 0 }}>
        Furniture is local pickup only for now. Over $500, sellers must send photos and delivery needs a signature.
        Not allowed on Yabe: {BANNED_ITEMS.join(", ")}.
      </p>
      <button className="btn accent" disabled={pending}>{pending ? "Posting…" : mode === "bids" ? "Post and start bidding" : "Post to the wanted board"}</button>
    </form>
  );
}
