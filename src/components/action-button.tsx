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
};

/** A one-button form that runs a server action and shows its error, if any. */
export function ActionButton({ action, fields, label, pendingLabel, className = "btn wide", disabled, confirmText }: Props) {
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
      <button className={className} disabled={disabled || pending}>
        {pending ? (pendingLabel ?? "One moment…") : label}
      </button>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
    </form>
  );
}
