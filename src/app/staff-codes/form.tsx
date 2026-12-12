"use client";

import { useActionState } from "react";
import { finishStaffCodes, startStaffCodes, type StaffCodesState } from "@/app/actions";

export function StaffCodesForm() {
  const [started, start, starting] = useActionState<StaffCodesState, FormData>(startStaffCodes, {});
  const [finished, finish, finishing] = useActionState<StaffCodesState, FormData>(finishStaffCodes, {});
  const setup = started.qrSvg ? started : null;

  if (!setup) {
    return (
      <form className="f" action={start}>
        {started.error && <p className="alert" role="alert">{started.error}</p>}
        <label>
          Your Yabe password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <button className="btn" disabled={starting}>{starting ? "One moment…" : "Continue"}</button>
      </form>
    );
  }

  return (
    <div className="f">
      <h2 style={{ margin: 0 }}>1. Scan this with your authenticator app</h2>
      <div
        role="img"
        aria-label="QR code for your authenticator app"
        style={{ width: 200, height: 200, background: "#fff", padding: 8 }}
        dangerouslySetInnerHTML={{ __html: setup.qrSvg! }}
      />
      {setup.setupKey && (
        <p className="who" style={{ margin: 0 }}>
          Can&apos;t scan? Choose &quot;enter a setup key&quot; in the app and type: <code>{setup.setupKey}</code>
        </p>
      )}

      <h2 style={{ margin: "12px 0 0" }}>2. Save your backup codes</h2>
      <p style={{ margin: 0 }}>
        If you lose your phone, each of these signs you in once. Save them in a password manager or print them, and
        keep them away from your phone. They won&apos;t be shown again.
      </p>
      <pre style={{ margin: 0, padding: 12, border: "1px solid currentColor", columns: 2 }}>
        {setup.backupCodes!.join("\n")}
      </pre>

      <h2 style={{ margin: "12px 0 0" }}>3. Enter the code the app shows</h2>
      <form className="f" action={finish}>
        {finished.error && <p className="alert" role="alert">{finished.error}</p>}
        <label>
          6-digit code
          <input name="code" required inputMode="numeric" pattern="[0-9 ]{6,7}" maxLength={7} autoComplete="one-time-code" />
        </label>
        <button className="btn" disabled={finishing}>{finishing ? "Checking…" : "Turn on sign-in codes"}</button>
      </form>
    </div>
  );
}
