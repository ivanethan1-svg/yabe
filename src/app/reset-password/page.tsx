import Link from "next/link";
import { ResetForm } from "./form";

export const metadata = { title: "Choose a new password" };

/** The reset link in the email lands here with ?token=..., or ?error=INVALID_TOKEN if it expired. */
export default async function Page({ searchParams }: PageProps<"/reset-password">) {
  const { token, error } = await searchParams;
  const valid = typeof token === "string" && token.length > 0 && !error;
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Choose a new password</h1>
      {valid ? (
        <>
          <p className="sub" style={{ marginBottom: 20 }}>This signs you out on every other device.</p>
          <ResetForm token={token} />
        </>
      ) : (
        <p className="sub">
          That link expired or was already used. <Link href="/forgot-password">Ask for a new one</Link>.
        </p>
      )}
    </div>
  );
}
