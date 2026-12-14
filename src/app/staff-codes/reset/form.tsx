"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestStaffCodesReset, type FormState } from "@/app/actions";

export function ResetRequestForm() {
  const [state, action, pending] = useActionState<FormState & { sent?: boolean }, FormData>(requestStaffCodesReset, {});
  if (state.sent) {
    return (
      <p className="banner" role="status">
        Check your inbox (and spam folder). We emailed you a link to reset your sign-in codes.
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
      <label>
        Password
        <input name="password" type="password" required autoComplete="current-password" />
      </label>
      <button className="btn" disabled={pending}>{pending ? "One moment…" : "Email me a reset link"}</button>
      <p className="who" style={{ margin: 0 }}>
        Found your phone or a backup code? <Link href="/sign-in">Sign in instead</Link>
      </p>
    </form>
  );
}
