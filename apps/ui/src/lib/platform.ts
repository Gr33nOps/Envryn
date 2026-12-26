export function isAndroidClient() {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

/** The same rule as the `phone:` variant in styles.css. */
export const PHONE_QUERY = "(max-width: 767px), (pointer: coarse) and (max-width: 1024px)";

/** How long after asking for a file the system picker may still be opening. */
const PICKER_OPENS_WITHIN_MS = 10_000;

let pickerRequestedAt: number | null = null;

/**
 * Call right before opening a system file picker.
 *
 * On Android a picker is a separate activity, so opening one hides Envryn just
 * like switching to another app does, and that locks the vault. This tells the
 * lock the difference (see `routes/vault/route.tsx`).
 */
export function expectFilePicker(): void {
  pickerRequestedAt = Date.now();
}

/** Whether the app was just hidden by its own file picker. Answers once per picker. */
export function hiddenByFilePicker(): boolean {
  const requestedAt = pickerRequestedAt;
  pickerRequestedAt = null;
  return requestedAt !== null && Date.now() - requestedAt < PICKER_OPENS_WITHIN_MS;
}
