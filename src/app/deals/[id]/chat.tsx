"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { sendMessageAction, type FormState } from "@/app/actions";

export type ChatLine = {
  id: string;
  kind: "me" | "them" | "sys";
  body: string | null;
  photoUrl: string | null;
  at: string; // ISO time
};

/** How often the open page asks the server whether anything changed. */
const POLL_MS = 4000;
/** Reload anyway after this many quiet checks (about a minute), so deadlines and anything the check doesn't cover stay current. */
const QUIET_CHECKS = 15;

const noSubscribe = () => () => {};

/**
 * A message time in the reader's own time zone. The server doesn't know that
 * zone (it would show UTC), so the time is only filled in once in the browser.
 */
function LocalTime({ iso }: { iso: string }) {
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!inBrowser) return null;
  return <>{new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</>;
}

/** Shrink a photo in the browser before upload: phones take 5-12 MB photos. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej()), "image/jpeg", 0.85));
  } catch {
    return file; // the server checks the type and size
  }
}

export function Chat(props: {
  dealId: string;
  otherName: string;
  lines: ChatLine[];
  /** Fingerprint of the deal as this page shows it (see dealPulse). */
  pulse: string | null;
  canSend: boolean;
  closedReason?: string;
}) {
  const router = useRouter();
  const [state, send, sending] = useActionState<FormState, FormData>(sendMessageAction, {});
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLInputElement>(null);

  // Stay scrolled to the newest message.
  const count = props.lines.length;
  useLayoutEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [count]);

  // Every few seconds while the tab is visible, ask the server for the deal's fingerprint
  // (one small query) and reload the page's contents only when it differs from the one this
  // page was built with. Reloading on every check rebuilt the whole deal page each time.
  const pulse = props.pulse;
  useEffect(() => {
    let quiet = 0;
    let busy = false;
    async function check() {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch(`/api/deals/${props.dealId}/pulse`, { cache: "no-store" });
        // Signed out or no longer part of the deal: reloading sends them to the right place.
        const changed = !res.ok || (await res.json()).v !== pulse;
        if (changed || ++quiet >= QUIET_CHECKS) {
          quiet = 0;
          router.refresh();
        }
      } catch {
        // Offline for a moment: try again on the next check.
      } finally {
        busy = false;
      }
    }
    const t = setInterval(check, POLL_MS);
    // Coming back to the tab: check right away rather than waiting for the next tick.
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, [router, props.dealId, pulse]);

  async function upload(file: File) {
    setUploading(true);
    setUploadError(null);
    const form = new FormData();
    form.set("photo", await shrink(file), "photo.jpg");
    const res = await fetch(`/api/deals/${props.dealId}/photos`, { method: "POST", body: form });
    if (!res.ok) setUploadError((await res.json().catch(() => null))?.error ?? "That photo didn't send. Try again.");
    setUploading(false);
    router.refresh();
  }

  return (
    <section className="chat" aria-label={`Chat with ${props.otherName}`}>
      <div className="chead">
        <div className="av" aria-hidden="true">{props.otherName[0]?.toUpperCase()}</div>
        <h3>{props.otherName}</h3>
      </div>
      <div className="msgs" ref={box} aria-live="polite">
        {props.lines.map((m) =>
          m.kind === "sys" ? (
            <div key={m.id} className="m sys">{m.body}</div>
          ) : (
            <div key={m.id} className={`m ${m.kind === "me" ? "me" : ""}`}>
              {m.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- private photos served by our own route
                <a href={m.photoUrl} target="_blank" rel="noreferrer"><img src={m.photoUrl} alt={`Photo from ${m.kind === "me" ? "you" : props.otherName}`} /></a>
              ) : (
                m.body
              )}
              <small>
                <LocalTime iso={m.at} />
                {m.kind === "them" && (
                  <>
                    {" · "}
                    <a href={`/report?message=${m.id}`} style={{ color: "inherit" }}>Report</a>
                  </>
                )}
              </small>
            </div>
          ),
        )}
      </div>
      {props.canSend ? (
        <form
          className="compose"
          action={(form) => {
            send(form);
            if (text.current) text.current.value = "";
          }}
        >
          <input type="hidden" name="dealId" value={props.dealId} />
          <label className="icon" title="Send a photo">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="6" width="18" height="14" rx="3" />
              <circle cx="12" cy="13" r="3.5" />
              <path d="M8 6l1.5-2h5L16 6" />
            </svg>
            <span className="sr-only">Send a photo</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic"
              hidden
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void upload(f);
              }}
            />
          </label>
          <input ref={text} type="text" name="body" placeholder={`Message ${props.otherName}`} autoComplete="off" aria-label="Message" maxLength={2000} />
          <button className="btn" disabled={sending || uploading}>{uploading ? "Sending photo…" : "Send"}</button>
        </form>
      ) : (
        <p className="who" style={{ padding: 14, margin: 0, borderTop: "1px solid var(--line)" }}>{props.closedReason}</p>
      )}
      {(state.error || uploadError) && (
        <p className="alert" role="alert" style={{ margin: 12 }}>{uploadError ?? state.error}</p>
      )}
    </section>
  );
}
