import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser, safeNext } from "@/lib/session";

export const metadata = { title: "Create your account" };

export default async function Page({ searchParams }: PageProps<"/sign-up">) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next);
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 20 }}>Create your account</h1>
      <AuthForm mode="sign-up" next={next} />
    </div>
  );
}
