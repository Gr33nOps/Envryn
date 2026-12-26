import * as React from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Archive,
  FolderClosed,
  Layers,
  Lock,
  Menu,
  MonitorSmartphone,
  RefreshCw,
  Settings,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useConflicts } from "@/lib/use-vault";
import { cn } from "@/lib/utils";

const primaryItems = [
  { to: "/vault", label: "Secrets", icon: Layers },
  { to: "/vault/projects", label: "Projects", icon: FolderClosed },
  { to: "/vault/devices", label: "Devices", icon: MonitorSmartphone },
] as const;

const moreItems = [
  { to: "/vault/sync", label: "Sync", icon: RefreshCw },
  { to: "/vault/backup", label: "Backup", icon: Archive },
  { to: "/vault/settings", label: "Settings", icon: Settings },
] as const;

const itemStyles =
  "group flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold text-muted-foreground focus-visible:-outline-offset-2 aria-[current=page]:text-foreground data-active:text-foreground";

const rowStyles =
  "flex h-14 w-full items-center gap-4 px-6 text-base active:bg-surface-3 [&_svg]:size-6 [&_svg]:text-muted-foreground";

/** The icon, in a filled pill when it marks where you are. */
function NavIcon({
  icon: Icon,
  active,
  badge,
}: Readonly<{ icon: LucideIcon; active: boolean; badge?: boolean }>) {
  return (
    <span
      className={cn(
        "relative inline-flex h-8 w-14 items-center justify-center rounded-full transition-colors [&_svg]:size-[22px]",
        active && "bg-primary text-primary-foreground",
      )}
    >
      <Icon />
      {badge && <span className="absolute right-3 top-1 size-2.5 rounded-full bg-warning" />}
    </span>
  );
}

export function MobileNavigation({ onLock }: Readonly<{ onLock: () => void }>) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const conflicts = useConflicts().data?.length ?? 0;
  const [moreOpen, setMoreOpen] = React.useState(false);

  const inMore = moreItems.some((item) => path.startsWith(item.to));

  return (
    <>
      <nav
        aria-label="Primary navigation"
        className="z-30 hidden shrink-0 border-t border-border bg-chrome pb-[env(safe-area-inset-bottom)] phone:flex"
      >
        {primaryItems.map((item) => {
          const active =
            item.to === "/vault"
              ? path.replace(/\/$/, "") === item.to || path.startsWith("/vault/category")
              : path.startsWith(item.to);
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active ? "page" : undefined}
              className={itemStyles}
            >
              <NavIcon icon={item.icon} active={active} />
              {item.label}
            </Link>
          );
        })}
        <button
          type="button"
          className={itemStyles}
          data-active={inMore || undefined}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          <NavIcon icon={Menu} active={inMore} badge={conflicts > 0} />
          More
        </button>
      </nav>

      <Drawer open={moreOpen} onOpenChange={setMoreOpen} shouldScaleBackground={false}>
        <DrawerContent>
          <DrawerTitle className="sr-only">More</DrawerTitle>
          <DrawerDescription className="sr-only">
            Sync, backup, settings, and locking the vault.
          </DrawerDescription>
          <ul className="pb-[calc(8px+env(safe-area-inset-bottom))] pt-2">
            {moreItems.map((item) => (
              <li key={item.to}>
                <DrawerClose asChild>
                  <Link to={item.to} className={rowStyles}>
                    <item.icon />
                    {item.label}
                    {item.to === "/vault/sync" && conflicts > 0 && (
                      <span className="ml-auto text-sm text-warning">{conflicts} to review</span>
                    )}
                  </Link>
                </DrawerClose>
              </li>
            ))}
            <li className="mt-2 border-t border-border pt-2">
              <DrawerClose asChild>
                <button type="button" className={rowStyles} onClick={onLock}>
                  <Lock />
                  Lock vault
                </button>
              </DrawerClose>
            </li>
          </ul>
        </DrawerContent>
      </Drawer>
    </>
  );
}
