import { ForgotForm } from "./form";

export const metadata = { title: "Forgot your password" };

export default function Page() {
  return (
    <div className="authcard">
      <h1 style={{ marginBottom: 12 }}>Forgot your password?</h1>
      <p className="sub" style={{ marginBottom: 20 }}>Enter your email and we&apos;ll send you a link to choose a new one.</p>
      <ForgotForm />
    </div>
  );
}
