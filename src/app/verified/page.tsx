import Link from "next/link";
import { safeNext } from "@/lib/session";

export const metadata = { title: "Email confirmed" };

/** Where the confirmation link in the sign-up email lands, after Better Auth checks it. */
export default async function Page({ searchParams }: PageProps<"/verified">) {
  const { error, next } = await searchParams;
  if (error) {
    return (
      <div className="authcard">
        <h1 style={{ marginBottom: 12 }}>That link didn&apos;t work</h1>
        <p className="sub" style={{ marginBottom: 20 }}>
          It may have expired or already been used. <Link href="/sign-in">Sign in</Link> and we&apos;ll email you a
          new one.
        </p>
      </div>
    );
  }
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Email confirmed</h1>
      <p className="sub" style={{ marginBottom: 20 }}>You&apos;re all set and signed in.</p>
      <Link className="btn" href={safeNext(next)}>Continue</Link>
    </div>
  );
}
