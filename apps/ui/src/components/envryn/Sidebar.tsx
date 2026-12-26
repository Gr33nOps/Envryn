import { Link, useRouterState } from "@tanstack/react-router";
import {
  Archive,
  Braces,
  CodeXml,
  Database,
  FileLock2,
  FolderClosed,
  KeyRound,
  Layers,
  Lock,
  MonitorSmartphone,
  RefreshCw,
  Search,
  Settings,
  Terminal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { categories, type Secret } from "@/lib/envryn-data";
import { useConflicts, useProjects, useSecretList } from "@/lib/use-vault";
import { cn } from "@/lib/utils";

interface Item {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  count?: number;
}

const categoryIcons: Record<keyof typeof categories, LucideIcon> = {
  "api-tokens": KeyRound,
  databases: Database,
  ssh: Terminal,
  notes: FileLock2,
  environments: CodeXml,
  custom: Braces,
};

export function navigationGroups(
  secrets: Secret[],
  projectCount: number,
  conflictCount = 0,
): { label?: string; items: Item[] }[] {
  return [
    {
      items: [
        { to: "/vault", label: "All secrets", icon: Layers, exact: true, count: secrets.length },
        { to: "/vault/projects", label: "Projects", icon: FolderClosed, count: projectCount },
      ],
    },
    {
      label: "By type",
      items: (Object.keys(categories) as (keyof typeof categories)[]).map((id) => ({
        to: `/vault/category/${id}`,
        label: categories[id].label,
        icon: categoryIcons[id],
        count: secrets.filter((secret) => categories[id].types.includes(secret.type)).length,
      })),
    },
    {
      label: "This vault",
      items: [
        { to: "/vault/devices", label: "Devices", icon: MonitorSmartphone },
        // Two devices disagreeing needs a decision, so it shows from anywhere.
        { to: "/vault/sync", label: "Sync", icon: RefreshCw, count: conflictCount },
        { to: "/vault/backup", label: "Backup", icon: Archive },
        { to: "/vault/settings", label: "Settings", icon: Settings },
      ],
    },
  ];
}

function NavItem({ item, active }: Readonly<{ item: Item; active: boolean }>) {
  return (
    <li>
      <Link
        to={item.to}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group flex h-[30px] items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:-outline-offset-2",
          active
            ? "bg-surface-3 font-semibold text-foreground"
            : "text-muted-foreground hover:bg-surface-2 hover:text-foreground",
        )}
      >
        <item.icon className={cn("size-4", active ? "text-success" : "text-subtle-foreground")} />
        <span className="flex-1 truncate">{item.label}</span>
        {/* A zero count says nothing, so an empty vault shows none. */}
        {!!item.count && (
          <span className="text-xs font-normal text-subtle-foreground">{item.count}</span>
        )}
      </Link>
    </li>
  );
}

export function Sidebar({
  onLock,
  onSearch,
}: Readonly<{ onLock: () => void; onSearch: () => void }>) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const secrets = useSecretList();
  const projects = useProjects();
  const conflicts = useConflicts().data?.length ?? 0;
  const groups = navigationGroups(secrets, projects.length, conflicts);

  return (
    <aside className="flex w-[216px] shrink-0 flex-col bg-chrome phone:hidden">
      <div className="px-3 pb-2 pt-3">
        <button
          type="button"
          aria-keyshortcuts="Control+K"
          onClick={onSearch}
          className="flex h-8 w-full items-center gap-2.5 rounded-md border border-input px-2.5 text-sm text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
        >
          <Search className="size-4" />
          <span>Search</span>
          <span className="kbd ml-auto">Ctrl K</span>
        </button>
      </div>
      <nav
        aria-label="Vault"
        className="flex-1 space-y-4 overflow-y-auto px-3 py-1 [scrollbar-width:thin]"
      >
        {groups.map((group) => (
          <div key={group.items[0]?.to}>
            {group.label && (
              <h2 className="px-2.5 pb-1 text-xs text-subtle-foreground">{group.label}</h2>
            )}
            <ul>
              {group.items.map((item) => (
                <NavItem
                  key={item.to}
                  item={item}
                  active={
                    item.exact ? path.replace(/\/$/, "") === item.to : path.startsWith(item.to)
                  }
                />
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="px-3 pb-3 pt-2">
        <button
          onClick={onLock}
          type="button"
          className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
        >
          <Lock className="size-4 text-subtle-foreground" />
          <span>Lock vault</span>
          <span className="kbd ml-auto">Ctrl L</span>
        </button>
      </div>
    </aside>
  );
}
