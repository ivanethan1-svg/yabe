import Link from "next/link";
import { codesResetLinkWorks } from "@/lib/staff-codes-reset";
import { ConfirmResetForm } from "./form";

export const metadata = { title: "Reset sign-in codes" };

/**
 * Where the emailed link lands. Opening it changes nothing (mail scanners open links too):
 * the reset happens only when the button is pressed.
 */
export default async function Page({ searchParams }: PageProps<"/staff-codes/reset/confirm">) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  if (!(await codesResetLinkWorks(token))) {
    return (
      <div className="authcard">
        <h1 style={{ marginBottom: 12 }}>This link doesn&apos;t work any more</h1>
        <p style={{ marginTop: 0, marginBottom: 20 }}>Reset links work once, for a short time, and only the newest one counts.</p>
        <Link className="btn" href="/staff-codes/reset">Ask for a new link</Link>
      </div>
    );
  }
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Turn off your sign-in codes?</h1>
      <p style={{ marginTop: 0, marginBottom: 20 }}>
        Your authenticator app and backup codes for Yabe will stop working, and every device will be signed out. You
        then sign in with your password and set up codes again before any staff page opens.
      </p>
      <ConfirmResetForm token={token} />
    </div>
  );
}
