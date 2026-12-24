import * as React from "react";
import {
  AlertTriangle,
  Bot,
  Braces,
  Cloud,
  CloudCog,
  CodeXml,
  Copy,
  CreditCard,
  Database,
  Eye,
  FileLock2,
  Film,
  GitBranch,
  Globe2,
  KeyRound,
  MessageSquare,
  MoreHorizontal,
  Terminal,
  Webhook,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { Secret } from "@/lib/envryn-data";
import { expiryInfo } from "@/lib/vault-repository";
import { copySecret } from "@/lib/vault-actions";
import { useDeleteSecret } from "@/lib/use-vault";
import { IpcError } from "@/lib/ipc";
import { ContextMenu } from "./ContextMenu";
import { DeleteSecretDialog } from "./SecretPanel";
import { StatusDot } from "./ui";
import { useVaultUI } from "./vault-context";

type Column = "project" | "environment" | "type" | "updated";

const ALL_COLUMNS: Column[] = ["project", "environment", "type", "updated"];

const COLUMN_LABELS: Record<Column, string> = {
  project: "Project",
  environment: "Environment",
  type: "Type",
  updated: "Updated",
};

const typeIcons: Partial<Record<Secret["type"], LucideIcon>> = {
  "API Key": KeyRound,
  Token: KeyRound,
  Environment: Braces,
  Database,
  SSH: Terminal,
  OAuth: KeyRound,
  Webhook,
  Note: FileLock2,
  Custom: Braces,
};

const providerIcons: Array<{ terms: string[]; icon: LucideIcon }> = [
  {
    terms: ["postgres", "mysql", "mariadb", "mongo", "redis", "database", "supabase"],
    icon: Database,
  },
  { terms: ["aws", "azure", "google cloud", "cloudflare", "digitalocean"], icon: Cloud },
  { terms: ["vercel", "netlify", "render", "railway", "cli"], icon: CloudCog },
  { terms: ["github", "gitlab", "bitbucket"], icon: GitBranch },
  {
    terms: ["openai", "anthropic", "groq", "perplexity", "hugging face", "replicate", "ai"],
    icon: Bot,
  },
  { terms: ["stripe", "paypal", "payment"], icon: CreditCard },
  { terms: ["slack", "discord", "telegram", "twilio"], icon: MessageSquare },
  { terms: ["igdb", "tmdb", "movie", "game"], icon: Film },
  { terms: ["api", "web", "http"], icon: Globe2 },
  { terms: ["environment", "env", "config"], icon: CodeXml },
];

function iconForSecret(secret: Pick<Secret, "name" | "provider" | "type">): LucideIcon {
  const searchable = `${secret.provider ?? ""} ${secret.name}`.toLowerCase();
  const words = searchable.split(/[^a-z0-9]+/).filter(Boolean);
  return (
    providerIcons.find(({ terms }) =>
      terms.some((term) => (term.length <= 3 ? words.includes(term) : searchable.includes(term))),
    )?.icon ??
    typeIcons[secret.type] ??
    Braces
  );
}

/**
 * A small pill flagging an approaching or past expiry. Deliberately silent for
 * credentials that expire far off ("ok" tone) so the list is not littered with
 * a date on every row -- only the ones a user needs to act on show here.
 */
function ExpiryChip({ expiresMs }: Readonly<{ expiresMs: number | null | undefined }>) {
  const expiry = expiryInfo(expiresMs);
  if (!expiry || expiry.tone === "ok") return null;
  const tone =
    expiry.tone === "expired"
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : "border-warning/40 bg-warning/10 text-warning";
  return (
    <span
      title={`Expires ${expiry.date}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-[11px] font-medium",
        tone,
      )}
    >
      <AlertTriangle className="size-2.5" />
      {expiry.label}
    </span>
  );
}

function environmentTone(environment: Secret["environment"]) {
  if (environment === "Production") return "warning" as const;
  if (environment === "Staging") return "syncing" as const;
  if (environment === "Development") return "neutral" as const;
  return "neutral" as const;
}

function SecretListCell({ column, secret }: Readonly<{ column: Column; secret: Secret }>) {
  if (column === "environment" && secret.environment !== "—") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <StatusDot tone={environmentTone(secret.environment)} />
        {secret.environment}
      </span>
    );
  }
  if (column === "environment") {
    return <span className="text-subtle-foreground">No environment</span>;
  }
  if (column === "type") {
    return (
      <span className="rounded-full border border-border bg-background/40 px-2 py-0.5 text-[11px]">
        {secret.type}
      </span>
    );
  }
  return <>{secret[column]}</>;
}

/** `IconButton` without the styled tooltip, which is too heavy three times per row. */
function RowAction({
  label,
  children,
  ...props
}: Readonly<React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-3 hover:text-foreground [&_svg]:size-3.5"
      {...props}
    >
      {children}
    </button>
  );
}

/** Memoised: selecting one of a thousand rows must not redraw the others. */
const SecretRow = React.memo(function SecretRow({
  secret,
  active,
  columns,
  gridTemplateColumns,
  onSelect,
  onMenu,
}: Readonly<{
  secret: Secret;
  active: boolean;
  columns: Column[];
  gridTemplateColumns: string;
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
          const compactViewport =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(max-width: 767px)").matches;
          if (compactViewport) onSelect(secret);
          else onMenu(secret, event.clientX, event.clientY);
        }}
        className={cn(
          "secret-row group relative grid min-h-[64px] cursor-pointer items-center gap-3 border-b border-border/55 px-3.5 text-[12.5px] transition-colors",
          active ? "bg-primary-muted/75" : "hover:bg-surface-2/60",
        )}
        style={{ gridTemplateColumns }}
      >
        {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}
        {/* The button's ::after covers the row, so all of it is clickable
            while screen readers and the Tab key meet a single control. */}
        <button
          type="button"
          aria-label={`Open ${secret.name} details`}
          aria-expanded={active}
          onClick={() => onSelect(active ? null : secret)}
          className="flex min-w-0 items-center gap-2.5 text-left after:absolute after:inset-0 after:content-['']"
        >
          <span className="secret-row-icon inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2 text-muted-foreground">
            {React.createElement(iconForSecret(secret), { className: "size-3.5" })}
          </span>
          <span className="min-w-0">
            <span
              className={cn(
                "secret-row-name block truncate text-[12.5px] font-medium",
                secret.type === "Environment" || secret.name === secret.name.toUpperCase()
                  ? "font-mono text-[11.5px]"
                  : "",
              )}
            >
              {secret.name}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-subtle-foreground">
              <span className="truncate">
                {secret.provider ?? secret.type}
                {secret.tags?.length ? ` · ${secret.tags.join(" · ")}` : ""}
              </span>
              <ExpiryChip expiresMs={secret.expiresMs} />
            </span>
          </span>
          {secret.damaged && (
            <span title="Needs review" role="img" aria-label="Needs review">
              <AlertTriangle className="size-3.5 shrink-0 text-warning" />
            </span>
          )}
        </button>
        {columns.map((column) => (
          <div
            key={column}
            data-column={column}
            className={cn(
              "secret-column pointer-events-none relative truncate text-[12px] text-muted-foreground",
              column === "updated" && "text-right",
              column === "environment" && secret.environment === "Production" && "text-foreground",
            )}
          >
            <SecretListCell column={column} secret={secret} />
          </div>
        ))}
        <div
          className={cn(
            "secret-row-actions relative z-10 flex items-center justify-end gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
            active ? "opacity-100" : "opacity-0",
          )}
        >
          <RowAction label="Copy secret" onClick={() => void copySecret(secret.id)}>
            <Copy />
          </RowAction>
          <RowAction label="Reveal details" onClick={() => onSelect(secret)}>
            <Eye />
          </RowAction>
          <RowAction
            label="More actions"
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
  columns = ALL_COLUMNS,
}: Readonly<{
  items: Secret[];
  columns?: Column[];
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
  const gridTemplateColumns = React.useMemo(
    () => `minmax(0,1.8fr) ${columns.map(() => "minmax(0,1fr)").join(" ")} 92px`,
    [columns],
  );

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
    <div className="secret-list overflow-hidden">
      <div
        className="secret-list-header grid items-center gap-3 border-b border-border bg-background/45 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-subtle-foreground"
        style={{ gridTemplateColumns }}
      >
        <div>Name</div>
        {columns.map((column) => (
          <div key={column} className={cn(column === "updated" && "text-right")}>
            {COLUMN_LABELS[column]}
          </div>
        ))}
        <div />
      </div>
      <ul>
        {items.map((secret) => (
          <SecretRow
            key={secret.id}
            secret={secret}
            active={selected?.id === secret.id}
            columns={columns}
            gridTemplateColumns={gridTemplateColumns}
            onSelect={select}
            onMenu={openMenu}
          />
        ))}
      </ul>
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
    </div>
  );
}
