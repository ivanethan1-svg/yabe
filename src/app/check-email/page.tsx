import Link from "next/link";

export const metadata = { title: "Check your email" };

export default async function Page({ searchParams }: PageProps<"/check-email">) {
  const { email } = await searchParams;
  const to = typeof email === "string" ? email : "your inbox";
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Check your email</h1>
      <p className="sub" style={{ marginBottom: 20 }}>
        We sent a link to <b>{to}</b>. Click it to confirm your address and finish creating your account. It works
        for 24 hours.
      </p>
      <p className="who">
        Nothing there? Check your spam folder. Or <Link href="/sign-in">sign in</Link> and we&apos;ll send a new link.
      </p>
    </div>
  );
}
