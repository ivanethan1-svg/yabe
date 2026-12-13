import Link from "next/link";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="empty">
      <h1>That page isn&apos;t here</h1>
      <p>The link may be old, or the listing may have been taken down.</p>
      <Link href="/" className="btn">Back to the wanted board</Link>
    </div>
  );
}
