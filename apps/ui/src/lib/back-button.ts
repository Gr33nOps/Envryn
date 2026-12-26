import * as React from "react";
import { useRouter } from "@tanstack/react-router";
import { exit, onBackButtonPress } from "@tauri-apps/api/app";
import { isTauri } from "@/lib/ipc";
import { isAndroidClient } from "@/lib/platform";

const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * What Android's Back button does while the vault is open: close what is on
 * top, then return to the previous page, and leave the app from the first one.
 *
 * Without this the webview steps back through its history, which ignores an
 * open secret or dialog.
 */
export function useBackButton(secretOpen: boolean, closeSecret: () => void) {
  const router = useRouter();
  const handler = React.useRef<() => void>(() => undefined);

  React.useEffect(() => {
    handler.current = () => {
      const details = document.querySelector<HTMLElement>("[data-back-closes]");
      if (document.querySelector(OPEN_LAYER)) {
        // Every layer already knows how to close itself, or when not to.
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      } else if (secretOpen) {
        closeSecret();
      } else if (details) {
        // Details a page opened by itself, such as those of a device.
        details.click();
      } else if (router.state.location.pathname.replace(/\/$/, "") !== "/vault") {
        if (router.history.canGoBack()) router.history.back();
        else void router.navigate({ to: "/vault", replace: true });
      } else {
        // Leaving hides the app, which also locks the vault.
        void exit();
      }
    };
  }, [closeSecret, router, secretOpen]);

  React.useEffect(() => {
    if (!isTauri() || !isAndroidClient()) return;
    const listener = onBackButtonPress(() => handler.current()).catch(() => undefined);
    return () => {
      void listener.then((active) => active?.unregister()).catch(() => undefined);
    };
  }, []);
}
