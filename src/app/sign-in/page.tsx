import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser, safeNext } from "@/lib/session";

export const metadata = { title: "Sign in" };

export default async function Page({ searchParams }: PageProps<"/sign-in">) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next);
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 20 }}>Sign in</h1>
      <AuthForm mode="sign-in" next={next} />
    </div>
  );
}
