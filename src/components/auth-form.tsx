"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signIn, signUp, type FormState } from "@/app/actions";

export function AuthForm({ mode, next }: { mode: "sign-in" | "sign-up"; next: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(mode === "sign-in" ? signIn : signUp, {});
  const v = state.values ?? {};
  const q = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <form className="f" action={action}>
      {state.error && <p className="alert" role="alert">{state.error}</p>}
      <input type="hidden" name="next" value={next} />
      {mode === "sign-up" && (
        <label>
          Your name
          <input name="name" required autoComplete="name" defaultValue={v.name} />
        </label>
      )}
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" defaultValue={v.email} />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
        />
      </label>
      {mode === "sign-up" && (
        <p className="who" style={{ margin: 0 }}>
          You must be 18 or older. By creating an account you agree to Yabe&apos;s{" "}
          <Link href="/terms" target="_blank">Terms of Service</Link> and{" "}
          <Link href="/privacy" target="_blank">Privacy Policy</Link>.
        </p>
      )}
      <button className="btn" disabled={pending}>
        {pending ? "One moment…" : mode === "sign-in" ? "Sign in" : "Create account"}
      </button>
      <p className="who" style={{ margin: 0 }}>
        {mode === "sign-in" ? (
          <>
            <Link href="/forgot-password">Forgot your password?</Link> · New to Yabe?{" "}
            <Link href={`/sign-up${q}`}>Create an account</Link>
          </>
        ) : (
          <>Already have an account? <Link href={`/sign-in${q}`}>Sign in</Link></>
        )}
      </p>
    </form>
  );
}
