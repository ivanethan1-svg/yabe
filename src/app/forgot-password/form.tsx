"use client";

import { useActionState } from "react";
import { forgotPassword, type FormState } from "@/app/actions";

export function ForgotForm() {
  const [state, action, pending] = useActionState<FormState & { sent?: boolean }, FormData>(forgotPassword, {});
  if (state.sent) {
    return (
      <p className="banner" role="status">
        If there&apos;s a Yabe account for that email, we sent it a link to choose a new password. It works for one
        hour.
      </p>
    );
  }
  return (
    <form className="f" action={action}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" defaultValue={state.values?.email} />
      </label>
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Email me a reset link"}</button>
    </form>
  );
}
