import Link from "next/link";

export default function NotFound() {
  return (
    <div className="empty">
      That page isn&apos;t here. <Link href="/">Back to the wanted board</Link>
    </div>
  );
}
