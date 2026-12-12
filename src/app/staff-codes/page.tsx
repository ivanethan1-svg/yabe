import { notFound, redirect } from "next/navigation";
import { staffHome } from "@/lib/staff";
import { requireUser } from "@/lib/session";
import { StaffCodesForm } from "./form";

export const metadata = { title: "Set up sign-in codes" };

/**
 * Staff powers need a code from an authenticator app at every sign-in, on top of the
 * password. A staff account without codes lands here from any staff page until it sets them up.
 */
export default async function Page() {
  const me = await requireUser("/staff-codes");
  if (!me.staffRole) notFound();
  if (me.twoFactorEnabled) redirect(staffHome(me.staffRole));
  return (
    <div className="authcard" style={{ maxWidth: 560 }}>
      <h1 style={{ marginBottom: 12 }}>Set up sign-in codes</h1>
      <p style={{ marginTop: 0 }}>
        Staff can see members&apos; details and Yabe&apos;s money, and some can refund buyers and end deals, so staff accounts sign in with a password and a
        6-digit code from an authenticator app on your phone. Someone who learns your password still can&apos;t get in.
      </p>
      <p className="who">
        You need an authenticator app first, such as Google Authenticator or Microsoft Authenticator (free in your
        phone&apos;s app store). It takes about two minutes.
      </p>
      <StaffCodesForm />
    </div>
  );
}
