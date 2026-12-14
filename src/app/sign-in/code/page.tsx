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
      <CodeForm next={next} />
    </div>
  );
}
