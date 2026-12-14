"use client";

import { useActionState } from "react";
import { confirmStaffCodesReset, type FormState } from "@/app/actions";

export function ConfirmResetForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(confirmStaffCodesReset, {});
  return (
    <form className="f" action={action}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="token" value={token} />
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Reset my sign-in codes"}</button>
    </form>
  );
}
