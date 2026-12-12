"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";

type Props = {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  fields: Record<string, string>;
  label: React.ReactNode;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
  /** Ask before running, for steps like backing out. */
  confirmText?: string;
  /** A required pick-one question shown above the button, sent as form field `name`. */
  choice?: { name: string; prompt: string; options: Readonly<Record<string, string>> };
};

/** A one-button form that runs a server action and shows its error, if any. */
export function ActionButton({ action, fields, label, pendingLabel, className = "btn wide", disabled, confirmText, choice }: Props) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form
      action={run}
      style={{ display: "grid", gap: 6 }}
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
    >
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {choice && <ChoiceSelect {...choice} />}
      <button className={className} disabled={disabled || pending}>
        {pending ? (pendingLabel ?? "One moment…") : label}
      </button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}

/** The reason picker used by ActionButton and plain forms. */
export function ChoiceSelect({ name, prompt, options }: { name: string; prompt: string; options: Readonly<Record<string, string>> }) {
  return (
    <select name={name} required defaultValue="" aria-label={prompt}>
      <option value="" disabled>
        {prompt}
      </option>
      {Object.entries(options).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );
}
