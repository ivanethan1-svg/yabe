import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser, safeNext } from "@/lib/session";

export const metadata = { title: "Sign in" };

export default async function Page({ searchParams }: PageProps<"/sign-in">) {
  const { next: rawNext, reset, codes } = await searchParams;
  const next = safeNext(rawNext);
  if (await getCurrentUser()) redirect(next);
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 20 }}>Sign in</h1>
      {reset && <p className="banner" role="status">Your password was changed. Sign in with the new one.</p>}
      {codes === "reset" && (
        <p className="banner" role="status">Your sign-in codes are off. Sign in with your password, then set up codes again.</p>
      )}
      <AuthForm mode="sign-in" next={next} />
    </div>
  );
}
