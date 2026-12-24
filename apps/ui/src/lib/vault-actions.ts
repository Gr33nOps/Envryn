import { toast } from "sonner";
import { clipboardCopy, settingsGet, IpcError } from "./ipc";
import { tauriVaultRepository } from "./vault-repository";

/**
 * Copy a secret value to the clipboard.
 *
 * The actual copy, tagging, and timed clear all happen in the Rust process
 * (`clipboard_copy` in src-tauri/src/ipc.rs), not here. That matters for two
 * reasons `navigator.clipboard` cannot provide: only the native Win32 call
 * can tag the write so Windows clipboard history and cloud clipboard sync
 * skip it (THREAT_MODEL.md V-08), and a timer living in the Rust process
 * keeps running regardless of what this webview's JS event loop is doing --
 * including while a modal, a slow render, or a background tab throttles it.
 */
export async function copyValue(value: string): Promise<void> {
  if (!value) {
    toast("Nothing to copy");
    return;
  }

  try {
    await clipboardCopy(value);
  } catch (err) {
    toast(err instanceof IpcError ? err.message : "That could not be copied.");
    return;
  }

  const { clipboard_clear_seconds } = await settingsGet().catch(() => ({
    clipboard_clear_seconds: 30,
  }));

  toast("Secret copied", {
    description: `Envryn clears the clipboard in ${clipboard_clear_seconds} seconds.`,
  });
}

/**
 * Fetch one secret and copy it, without ever showing it.
 *
 * Lists carry no secret material, so the value is read on demand here. It is
 * not kept anywhere: not in component state, and not in the query cache.
 */
export async function copySecret(id: string): Promise<void> {
  let value: string;
  try {
    value = await tauriVaultRepository.revealSecret(id);
  } catch (err) {
    toast(err instanceof IpcError ? err.message : "That secret could not be copied.");
    return;
  }
  await copyValue(value);
}
