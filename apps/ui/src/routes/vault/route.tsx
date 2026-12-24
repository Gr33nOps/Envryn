import * as React from "react";
import { createFileRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Search, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Sidebar } from "@/components/envryn/Sidebar";
import { SecretPanel } from "@/components/envryn/SecretPanel";
import { SecretFormModal } from "@/components/envryn/SecretForm";
import { SearchPalette } from "@/components/envryn/SearchPalette";
import { EnvImportModal } from "@/components/envryn/EnvImportModal";
import { MobileNavigation } from "@/components/envryn/MobileNavigation";
import { Wordmark } from "@/components/envryn/Logo";
import { Button, EmptyState } from "@/components/envryn/ui";
import { VaultUIContext, type ImportPreset } from "@/components/envryn/vault-context";
import { type Secret } from "@/lib/envryn-data";
import { useClearVaultCache, useSecrets, useSettings, useVaultStatus } from "@/lib/use-vault";
import { copySecret } from "@/lib/vault-actions";
import { IpcError, isTauri, syncListenStart, syncListenStop, vaultLock } from "@/lib/ipc";
import { useAutoSync } from "@/lib/auto-sync";
import { useBackButton } from "@/lib/back-button";
import { hiddenByFilePicker, isAndroidClient } from "@/lib/platform";

export const Route = createFileRoute("/vault")({
  component: VaultLayout,
});

function TopBar({ onSearch }: Readonly<{ onSearch: () => void }>) {
  return (
    <header className="vault-topbar titlebar flex h-[50px] shrink-0 items-center gap-3 border-b border-border bg-background px-4">
      <Wordmark className="mobile-wordmark" size={25} />
      <button
        type="button"
        aria-keyshortcuts="Control+K"
        className="topbar-search group flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-surface px-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-2 md:max-w-[420px]"
        onClick={onSearch}
      >
        <Search className="size-3.5 text-subtle-foreground" />
        <span className="flex-1 truncate text-[11.5px] text-muted-foreground">
          Search everywhere
        </span>
        <span className="kbd">Ctrl K</span>
      </button>
    </header>
  );
}

/** Secrets missing from the list are the one thing a vault must never keep quiet about. */
function UnreadableNotice() {
  const count = useVaultStatus().data?.unreadable_records ?? 0;
  if (count === 0) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-warning/35 bg-warning/10 px-4 py-2.5 text-[12px] text-warning"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <p>
        {count === 1 ? "1 secret" : `${count} secrets`} could not be read and{" "}
        {count === 1 ? "is" : "are"} missing from this list. The stored data may be damaged. If you
        have a backup, keep it safe and restore from it.
      </p>
    </div>
  );
}

/**
 * Lock after inactivity, and when Envryn goes to the background.
 *
 * Android has no equivalent of the system-wide idle timer the Windows build
 * uses, so the mobile shell measures interaction inside Envryn instead.
 * Leaving the app and turning the screen off both show up as `document.hidden`.
 */
function useMobileAutoLock(lock: () => void) {
  const minutes = useSettings().data?.auto_lock_minutes ?? 5;

  React.useEffect(() => {
    if (!isTauri() || !isAndroidClient()) return;
    const delay = Math.max(1, minutes) * 60_000;
    let lastActive = Date.now();
    let timer = window.setTimeout(lock, delay);

    const onActivity = () => {
      lastActive = Date.now();
      window.clearTimeout(timer);
      timer = window.setTimeout(lock, delay);
    };
    const onVisibility = () => {
      if (document.hidden) {
        // Choosing a file also hides the app. The timer still applies.
        if (!hiddenByFilePicker()) lock();
      } else if (Date.now() - lastActive >= delay) {
        // Timers are paused in the background, so check the clock.
        lock();
      }
    };

    const events = ["pointerdown", "keydown", "input", "scroll"] as const;
    for (const event of events) window.addEventListener(event, onActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, onActivity);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [lock, minutes]);
}

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)
  );
}

function VaultLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const secretsQuery = useSecrets();
  const { data: secrets } = secretsQuery;
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  // A secret opened on one page has no place beside another, such as Settings.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [openedOn, setOpenedOn] = React.useState(pathname);
  if (openedOn !== pathname) {
    setOpenedOn(pathname);
    setSelectedId(null);
  }
  const [formOpen, setFormOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Secret | null>(null);
  const [preset, setPreset] = React.useState<Partial<Secret> | undefined>();
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const [importPreset, setImportPreset] = React.useState<ImportPreset | undefined>();
  /** The rows on screen, in order. A ref: only the arrow keys read it. */
  const visible = React.useRef<Secret[]>([]);

  // Looked up rather than stored, so the panel shows saved edits at once and
  // closes when the secret is deleted, here or on another device.
  const selected = React.useMemo(
    () => secrets?.find((secret) => secret.id === selectedId) ?? null,
    [secrets, selectedId],
  );
  const select = React.useCallback((secret: Secret | null) => {
    setSelectedId(secret?.id ?? null);
  }, []);
  const setVisible = React.useCallback((items: Secret[]) => {
    visible.current = items;
  }, []);

  const clearVaultCache = useClearVaultCache();

  // Keep paired devices in sync in the background while unlocked and visible
  // (off when "Sync automatically" is turned off in Settings).
  useAutoSync();

  // A sync (either a manual "Sync now" or an inbound push from a paired
  // device) applies records to the database underneath the cached lists. The
  // backend emits this once records actually changed; refetch so the new or
  // updated secrets appear immediately instead of after a relock/restart --
  // this is the other half of the fix for "sync says done but the list is
  // still old" (see src-tauri/src/sync.rs and Vault::reload_index).
  React.useEffect(() => {
    const unlisten = listen("vault://records-changed", () => {
      for (const key of ["secrets", "projects", "devices", "conflicts", "vault-status"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      toast("Vault updated from another device");
    }).catch(() => undefined);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, [queryClient]);

  // Stay reachable for the whole unlocked vault session. Previously the
  // listener and mDNS advertisement existed only while the Sync page was
  // mounted, which meant a paired device disappeared as soon as its user
  // viewed any other page. The backend also stops the listener itself as
  // soon as the vault locks; this cleanup handles normal navigation/unmount.
  React.useEffect(() => {
    if (!isTauri()) return;
    void syncListenStart().catch(() => {
      // Outbound sync remains usable if this device cannot bind a listener.
      // The Sync page will report the peer as offline if neither direction
      // can establish a connection.
    });
    return () => void syncListenStop().catch(() => undefined);
  }, []);

  // The client-side half of locking: drop everything read from the vault and
  // leave the screen, which unmounts every form and panel with it. Shared
  // between a manual lock and the backend's own, which has already done the
  // Rust-side half (zeroizing keys) by the time either path reaches this.
  const finishLocking = React.useCallback(() => {
    clearVaultCache();
    toast("Vault locked");
    void navigate({ to: "/", replace: true });
  }, [clearVaultCache, navigate]);

  const lockVault = React.useCallback(async () => {
    // Order matters: the Rust core zeroizes its keys first, then the client
    // side cleans up. If the core did not lock, say so, because a "locked"
    // screen over an open vault is worse than no lock at all.
    try {
      await vaultLock();
    } catch {
      toast("The vault could not be locked", {
        description: "Close Envryn to be sure it is locked.",
      });
      return;
    }
    finishLocking();
  }, [finishLocking]);
  const lock = React.useCallback(() => void lockVault(), [lockVault]);

  useMobileAutoLock(lock);
  const closeSecret = React.useCallback(() => select(null), [select]);
  useBackButton(selected !== null, closeSecret);

  // The vault can also lock itself: idle auto-lock (src-tauri/src/autolock.rs)
  // runs entirely in Rust and has no way to call back into React directly, so
  // it emits this event instead.
  React.useEffect(() => {
    const unlisten = listen("vault-locked", finishLocking).catch(() => undefined);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, [finishLocking]);

  // Opened while locked, for example by reloading the page. Nothing here can
  // work, so go and ask for the password.
  const listError = secretsQuery.error;
  const locked = listError instanceof IpcError && listError.code === "locked";
  React.useEffect(() => {
    if (locked) void navigate({ to: "/", replace: true });
  }, [locked, navigate]);

  const ctx = React.useMemo(
    () => ({
      selected,
      select,
      setVisible,
      openAdd: (p?: Partial<Secret>) => {
        setEditing(null);
        setPreset(p);
        setFormOpen(true);
      },
      openEdit: (s: Secret) => {
        setEditing(s);
        setPreset(undefined);
        setFormOpen(true);
      },
      openSearch: () => setSearchOpen(true),
      openImport: (preset?: ImportPreset) => {
        setImportPreset(preset);
        setImportOpen(true);
      },
    }),
    [selected, select, setVisible],
  );

  React.useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const ctrl = event.ctrlKey && !event.altKey && !event.shiftKey;

      // Locking works from anywhere, including half-way through a form.
      if (ctrl && key === "l") {
        event.preventDefault();
        lock();
        return;
      }

      // The rest acts on the page, which is out of reach behind a dialog.
      // `defaultPrevented` covers the Escape that has just closed one.
      if (event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

      if (ctrl && key === "k") {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (ctrl && key === "n") {
        event.preventDefault();
        ctx.openAdd();
        return;
      }

      if (isEditable(event.target) || !selected) return;
      if (event.key === "Escape") {
        select(null);
      } else if (ctrl && key === "c") {
        // Text the user has highlighted is what they mean to copy.
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        void copySecret(selected.id);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const rows = visible.current;
        const index = rows.findIndex((secret) => secret.id === selected.id);
        const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (index < 0 || !next) return;
        event.preventDefault();
        select(next);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx, lock, select, selected]);

  let page = <Outlet />;
  if (secretsQuery.isPending || locked) {
    page = (
      <p role="status" className="px-5 py-10 text-center text-[12.5px] text-muted-foreground">
        Opening your vault...
      </p>
    );
  } else if (!secrets) {
    page = (
      <div className="px-5 py-10">
        <EmptyState
          title="Your secrets could not be loaded"
          body={listError?.message ?? "Something went wrong. Your vault is unaffected."}
          action={
            <Button variant="primary" onClick={() => void secretsQuery.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <VaultUIContext.Provider value={ctx}>
      <div className="app-frame flex h-full flex-col overflow-hidden bg-background">
        <div className="flex min-h-0 flex-1">
          <Sidebar onLock={lock} />
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <TopBar onSearch={() => setSearchOpen(true)} />
            <UnreadableNotice />
            <div className="min-h-0 flex-1 overflow-y-auto">{page}</div>
          </main>
          {selected && <SecretPanel key={selected.id} secret={selected} />}
        </div>
      </div>
      <MobileNavigation onLock={lock} />
      <SecretFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        secret={editing}
        preset={preset}
      />
      <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} onSelect={select} />
      <EnvImportModal open={importOpen} onOpenChange={setImportOpen} preset={importPreset} />
    </VaultUIContext.Provider>
  );
}
