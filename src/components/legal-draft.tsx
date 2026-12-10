/** Shown on the terms and privacy pages until a lawyer has reviewed them. */
export const LEGAL_UPDATED = "December 10, 2026";

export function DraftNotice() {
  return (
    <p className="draft" role="note">
      <b>Draft, pending lawyer review.</b> This page describes how Yabe works today. It has not been reviewed by a
      lawyer yet and will change before Yabe opens to the public. Items in [brackets] are still to be filled in.
    </p>
  );
}
