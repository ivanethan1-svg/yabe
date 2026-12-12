"use client";

import { useActionState } from "react";
import { postListing, type FormState } from "@/app/actions";
import { BANNED_ITEMS, CATEGORIES, CONDITIONS } from "@/lib/rules";

export function PostForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(postListing, {});
  const v = state.values ?? {};
  const fe = state.fieldErrors ?? {};
  const err = (k: keyof typeof fe) =>
    fe[k] ? <span className="err" id={`${k}-err`}>{fe[k]}</span> : null;
  const inv = (k: keyof typeof fe) =>
    fe[k] ? { "aria-invalid": true, "aria-describedby": `${k}-err` } : {};

  return (
    <form className="f" action={action} noValidate>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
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
          Your price
          <div className="pin">
            <b>$</b>
            <input name="price" type="number" min={5} step={1} required inputMode="numeric" placeholder="95" defaultValue={v.price} {...inv("price")} />
          </div>
          {err("price")}
        </label>
      </div>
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
      <button className="btn accent" disabled={pending}>{pending ? "Posting…" : "Post to the wanted board"}</button>
    </form>
  );
}
