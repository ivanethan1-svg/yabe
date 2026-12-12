import { redirect } from "next/navigation";
import { getCurrentUser, safeNext } from "@/lib/session";
import { CodeForm } from "./form";

export const metadata = { title: "Sign-in code" };

/** Staff accounts land here after their password: the code from their authenticator app finishes signing in. */
export default async function Page({ searchParams }: PageProps<"/sign-in/code">) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next);
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Enter your sign-in code</h1>
      <p className="who" style={{ marginTop: 0 }}>
        Open your authenticator app and enter the 6-digit code it shows for Yabe. The code changes every 30 seconds.
      </p>
      <CodeForm next={next} />
    </div>
  );
}
