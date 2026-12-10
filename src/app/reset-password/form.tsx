"use client";

import { useActionState } from "react";
import { resetPassword, type FormState } from "@/app/actions";

export function ResetForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(resetPassword, {});
  return (
    <form className="f" action={action}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="token" value={token} />
      <label>
        New password
        <input name="password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" />
      </label>
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Save new password"}</button>
    </form>
  );
}
