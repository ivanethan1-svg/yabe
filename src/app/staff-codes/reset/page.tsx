import { RESET_LINK_MINUTES } from "@/lib/staff-codes-reset";
import { ResetRequestForm } from "./form";

export const metadata = { title: "Reset sign-in codes" };

/** For staff who lost their phone and their backup codes. Works signed in or out. */
export default function Page() {
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Reset your sign-in codes</h1>
      <p style={{ marginTop: 0 }}>
        Use this if you can&apos;t get a code from your authenticator app and have no backup codes left. Enter your
        email and password and we&apos;ll email you a link that works for {RESET_LINK_MINUTES} minutes.
      </p>
      <p className="who" style={{ marginBottom: 20 }}>
        The link turns your codes off and signs you out everywhere. You then sign in with your password and set up
        codes again. Yabe&apos;s owners are told whenever codes are reset.
      </p>
      <ResetRequestForm />
    </div>
  );
}
