import * as React from "react";
import { AlertTriangle, Copy, Eye, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { environmentLabel, environmentTone, isCodeName, type Secret } from "@/lib/envryn-data";
import { iconForSecret } from "@/lib/secret-icons";
import { expiryInfo } from "@/lib/vault-repository";
import { copySecret } from "@/lib/vault-actions";
import { useDeleteSecret } from "@/lib/use-vault";
import { IpcError } from "@/lib/ipc";
import { PHONE_QUERY } from "@/lib/platform";
import { ContextMenu } from "./ContextMenu";
import { DeleteSecretDialog } from "./SecretPanel";
import { StatusDot } from "./ui";
import { useVaultUI } from "./vault-context";

type Column = "project" | "environment" | "type" | "updated";

const COLUMN_LABELS: Record<Column, string> = {
  project: "Project",
  environment: "Environment",
  type: "Type",
  updated: "Updated",
};

/**
 * Each column with the width the list needs before it shows. The list itself is
 * measured, not the window, because an open secret takes a third of the space.
 * Below the first width a row says the same things on a second line instead.
 */
const LAYOUTS: Record<"all" | "project", [Column, string][]> = {
  all: [
    ["project", "hidden @min-[600px]:block"],
    ["environment", "hidden @min-[600px]:block"],
    ["type", "hidden @min-[940px]:block"],
    ["updated", "hidden @min-[760px]:block"],
  ],
  project: [
    ["type", "hidden @min-[600px]:block"],
    ["updated", "hidden @min-[600px]:block"],
  ],
};

/** The second line of a row that is too narrow for columns. */
function rowSummary(secret: Secret, layout: "all" | "project"): string {
  if (layout === "project") return secret.type;
  return [secret.project, secret.environment === "—" ? "" : secret.environment]
    .filter(Boolean)
    .concat(secret.type)
    .slice(0, 2)
    .join(", ");
}

/**
 * Flags an approaching or past expiry. Silent for credentials that expire far
 * off, so the list only shows dates the user needs to act on.
 */
function ExpiryLabel({
  expiresMs,
  compact = false,
}: Readonly<{ expiresMs: number | null | undefined; compact?: boolean }>) {
  const expiry = expiryInfo(expiresMs);
  if (!expiry || expiry.tone === "ok") return null;
  return (
    <span
      title={`Expires ${expiry.date}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs",
        expiry.tone === "expired" ? "text-destructive" : "text-warning",
      )}
    >
      <AlertTriangle className="size-3.5" />
      {/* Beside a name in a narrow list, the icon has to do. */}
      <span className={cn(compact && "sr-only @min-[760px]:not-sr-only")}>{expiry.label}</span>
    </span>
  );
}

function SecretListCell({ column, secret }: Readonly<{ column: Column; secret: Secret }>) {
  if (column === "environment") {
    return secret.environment === "—" ? (
      <span className="text-subtle-foreground">{environmentLabel(secret.environment)}</span>
    ) : (
      <span className="inline-flex items-center gap-2">
        <StatusDot tone={environmentTone(secret.environment)} />
        {secret.environment}
      </span>
    );
  }
  if (column === "project" && !secret.project) {
    return <span className="text-subtle-foreground">No project</span>;
  }
  return <>{secret[column]}</>;
}

/** `IconButton` without the styled tooltip, which is too heavy three times per row. */
function RowAction({
  label,
  className,
  children,
  ...props
}: Readonly<React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-3 hover:text-foreground active:bg-surface-3 phone:size-12 [&_svg]:size-4 phone:[&_svg]:size-5",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Memoised: selecting one of a thousand rows must not redraw the others. */
const SecretRow = React.memo(function SecretRow({
  secret,
  active,
  layout,
  onSelect,
  onMenu,
}: Readonly<{
  secret: Secret;
  active: boolean;
  layout: "all" | "project";
  onSelect: (secret: Secret | null) => void;
  onMenu: (secret: Secret, x: number, y: number) => void;
}>) {
  const ref = React.useRef<HTMLLIElement>(null);

  // Arrow keys can select a row that is scrolled out of view.
  React.useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  return (
    <li ref={ref} className="secret-list-item">
      <div
        onContextMenu={(event) => {
          event.preventDefault();
          // A menu at the finger is easy to clip on a touch screen. Opening
          // the details is the useful equivalent of a long press there.
          const phone =
            typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
          if (phone) onSelect(secret);
          else onMenu(secret, event.clientX, event.clientY);
        }}
        className={cn(
          "group relative flex min-h-(--row) cursor-pointer items-center gap-4 border-b border-border/70 pl-(--gutter) pr-3 text-sm transition-colors phone:gap-1 phone:pr-1 phone:active:bg-surface-2",
          active ? "bg-surface-3" : "hover:bg-surface",
        )}
      >
        {/* The button's ::after covers the row, so all of it is clickable
            while screen readers and the Tab key meet a single control. */}
        <button
          type="button"
          aria-expanded={active}
          onClick={() => onSelect(active ? null : secret)}
          className="flex min-w-0 flex-[2.2_1_0] items-center gap-3 py-1.5 text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring phone:gap-4"
        >
          {React.createElement(iconForSecret(secret), {
            className: "size-4 shrink-0 text-subtle-foreground phone:size-6",
          })}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "truncate",
                  isCodeName(secret) ? "font-mono text-sm" : "font-semibold phone:text-base",
                )}
              >
                {secret.name}
              </span>
              {secret.damaged && (
                <span title="Needs review" role="img" aria-label="Needs review">
                  <AlertTriangle className="size-4 shrink-0 text-warning" />
                </span>
              )}
              <span className="hidden shrink-0 @min-[600px]:inline-flex">
                <ExpiryLabel compact expiresMs={secret.expiresMs} />
              </span>
            </span>
            <span className="mt-px flex items-center gap-2 text-xs text-muted-foreground @min-[600px]:hidden">
              <span className="truncate">{rowSummary(secret, layout)}</span>
              <ExpiryLabel expiresMs={secret.expiresMs} />
            </span>
          </span>
        </button>
        {LAYOUTS[layout].map(([column, visibility]) => (
          <div
            key={column}
            className={cn(
              "pointer-events-none min-w-0 flex-1 truncate text-muted-foreground",
              visibility,
            )}
          >
            <SecretListCell column={column} secret={secret} />
          </div>
        ))}
        <div
          className={cn(
            "relative z-10 flex w-[92px] shrink-0 items-center justify-end transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 phone:w-auto phone:opacity-100",
            active ? "opacity-100" : "opacity-0",
          )}
        >
          <RowAction label="Copy secret" onClick={() => void copySecret(secret.id)}>
            <Copy />
          </RowAction>
          <RowAction
            label="Reveal details"
            className="phone:hidden"
            onClick={() => onSelect(secret)}
          >
            <Eye />
          </RowAction>
          <RowAction
            label="More actions"
            className="phone:hidden"
            aria-haspopup="menu"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onMenu(secret, box.left, box.bottom + 4);
            }}
          >
            <MoreHorizontal />
          </RowAction>
        </div>
      </div>
    </li>
  );
});

export function SecretList({
  items,
  layout = "all",
}: Readonly<{
  items: Secret[];
  /** "project" leaves out what the page around the list already says. */
  layout?: "all" | "project";
}>) {
  const { selected, select, openEdit, setVisible } = useVaultUI();
  const deleteSecret = useDeleteSecret();
  const [menu, setMenu] = React.useState<{ secret: Secret; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = React.useState<Secret | null>(null);

  const openMenu = React.useCallback(
    (secret: Secret, x: number, y: number) => setMenu({ secret, x, y }),
    [],
  );
  const closeMenu = React.useCallback(() => setMenu(null), []);

  React.useEffect(() => {
    setVisible(items);
    return () => setVisible([]);
  }, [items, setVisible]);

  async function remove(secret: Secret) {
    try {
      await deleteSecret.mutateAsync(secret.id);
      toast("Secret deleted");
    } catch (err) {
      toast(err instanceof IpcError ? err.message : "That secret could not be deleted.");
    }
  }

  return (
    // The menu and dialog stay outside the measured box: inside it, "fixed"
    // would mean fixed to the list.
    <>
      <div className="@container phone:pb-24">
        <div className="sticky top-(--list-top,var(--header)) z-10 hidden h-8 items-center gap-4 border-b border-border bg-background pl-(--gutter) pr-3 text-xs text-subtle-foreground @min-[600px]:flex phone:hidden">
          <div className="flex-[2.2_1_0]">Name</div>
          {LAYOUTS[layout].map(([column, visibility]) => (
            <div key={column} className={cn("min-w-0 flex-1", visibility)}>
              {COLUMN_LABELS[column]}
            </div>
          ))}
          <div className="w-[92px] shrink-0" />
        </div>
        <ul>
          {items.map((secret) => (
            <SecretRow
              key={secret.id}
              secret={secret}
              active={selected?.id === secret.id}
              layout={layout}
              onSelect={select}
              onMenu={openMenu}
            />
          ))}
        </ul>
      </div>
      {menu && (
        <ContextMenu
          // A fresh menu per row, so it measures and takes focus again.
          key={`${menu.secret.id}-${menu.x}-${menu.y}`}
          x={menu.x}
          y={menu.y}
          label={`Actions for ${menu.secret.name}`}
          onClose={closeMenu}
          items={[
            { label: "Reveal details", onSelect: () => select(menu.secret) },
            { label: "Copy value", onSelect: () => void copySecret(menu.secret.id) },
            { label: "Edit secret", onSelect: () => openEdit(menu.secret) },
            { label: "Delete secret", danger: true, onSelect: () => setDeleting(menu.secret) },
          ]}
        />
      )}
      <DeleteSecretDialog
        secret={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
      />
    </>
  );
}
