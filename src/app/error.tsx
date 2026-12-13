"use client"; // Error pages must be client components

import Link from "next/link";
import { useEffect } from "react";

/** Shown when a page crashes, in place of the browser's bare error screen. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="empty" role="alert">
      <h1>Something went wrong</h1>
      <p>That&apos;s on us, not you. Nothing was charged or changed by this error. Try again in a moment.</p>
      <div className="btns">
        <button className="btn" onClick={() => retry()}>Try again</button>
        <Link href="/" className="btn ghost">Back to the wanted board</Link>
      </div>
    </div>
  );
}
