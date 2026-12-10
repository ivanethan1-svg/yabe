"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";

type Props = {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  fields: Record<string, string>;
  /** A text box, e.g. the explanation both sides will read. */
  text?: { name: string; label: string; rows?: number; defaultValue?: string; short?: boolean; optional?: boolean };
  /** A required pick-one question shown above the text box. */
  choices?: { name: string; legend: string; options: { value: string; label: string }[]; defaultValue?: string };
  label: string;
  danger?: boolean;
  confirmText?: string;
};

/** A small staff form: hidden ids, an optional text box, one button, and the error if any. */
export function StaffForm({ action, fields, text, choices, label, danger, confirmText }: Props) {
  const [state, run, pending] = useActionState(action, {});
  const v = state.values ?? {};
  return (
    <form
      className="f"
      action={run}
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
    >
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      {Object.entries(fields).map(([k, val]) => (
        <input key={k} type="hidden" name={k} value={val} />
      ))}
      {choices && (
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
          <legend style={{ fontWeight: 700, marginBottom: 4 }}>{choices.legend}</legend>
          {choices.options.map((o) => (
            <label key={o.value} style={{ display: "flex", gap: 8, alignItems: "start", fontWeight: 400 }}>
              <input
                type="radio"
                name={choices.name}
                value={o.value}
                required
                defaultChecked={(v[choices.name] ?? choices.defaultValue) === o.value}
                style={{ width: "auto", minHeight: 0, marginTop: 4 }}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {text && (
        <label>
          {text.label}
          {text.short ? (
            <input name={text.name} required={!text.optional} defaultValue={v[text.name] ?? text.defaultValue} maxLength={60} />
          ) : (
            <textarea name={text.name} rows={text.rows ?? 3} required={!text.optional} minLength={text.optional ? undefined : 10} maxLength={1000} defaultValue={v[text.name] ?? text.defaultValue} />
          )}
        </label>
      )}
      <button className={danger ? "btn ghost wide" : "btn wide"} disabled={pending}>
        {pending ? "One moment…" : label}
      </button>
    </form>
  );
}
