"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { signInCode, type FormState } from "@/app/actions";

export function CodeForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(signInCode, {});
  const [backup, setBackup] = useState(false);
  return (
    <form className="f" action={action}>
      <p className="who" style={{ margin: 0 }}>
        {backup
          ? "Enter one of the backup codes you saved when you set up sign-in codes. Each one works once."
          : "Open your authenticator app and enter the 6-digit code it shows for Yabe. The code changes every 30 seconds."}
      </p>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="kind" value={backup ? "backup" : "app"} />
      <label>
        {backup ? "Backup code" : "6-digit code"}
        <input
          key={backup ? "backup" : "app"}
          name="code"
          required
          autoFocus
          autoComplete="one-time-code"
          {...(backup ? { maxLength: 40 } : { inputMode: "numeric" as const, pattern: "[0-9 ]{6,7}", maxLength: 7 })}
        />
      </label>
      <button className="btn" disabled={pending}>{pending ? "Checking…" : "Sign in"}</button>
      <p className="who" style={{ margin: 0 }}>
        <button type="button" className="linkish" onClick={() => setBackup(!backup)}>
          {backup ? "Use the code from my app instead" : "Lost your phone? Use a backup code"}
        </button>{" "}
        · <Link href="/sign-in">Start over</Link>
      </p>
      {backup && (
        <p className="who" style={{ margin: 0 }}>
          No backup codes either? <Link href="/staff-codes/reset">Reset your sign-in codes by email</Link>
        </p>
      )}
    </form>
  );
}
