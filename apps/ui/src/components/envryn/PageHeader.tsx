import * as React from "react";
import { TriangleAlert } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useVaultStatus } from "@/lib/use-vault";
import { cn } from "@/lib/utils";
import { Button } from "./ui";

/** Secrets missing from the list are the one thing a vault must never keep quiet about. */
function UnreadableNotice() {
  const count = useVaultStatus().data?.unreadable_records ?? 0;
  if (count === 0) return null;
  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-3 bg-warning px-(--gutter) py-3 text-sm text-primary-foreground"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <p className="max-w-[90ch]">
        {count === 1 ? "1 secret" : `${count} secrets`} could not be read and{" "}
        {count === 1 ? "is" : "are"} missing from this list. The stored data may be damaged. If you
        have a backup, keep it safe and restore from it.
      </p>
    </div>
  );
}

export interface PageAction {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  loading?: boolean;
}

/**
 * The top of every page: a toolbar on a PC, an app bar on a phone.
 *
 * `action` is the one thing the page is for. It is a button beside the title
 * on a PC and floats within reach of the thumb on a phone, with the same name
 * in both places.
 */
export function PageHeader({
  title,
  count,
  back,
  children,
  action,
}: Readonly<{
  title: React.ReactNode;
  count?: number | undefined;
  /** Where the back arrow goes, on pages that belong to another one. */
  back?: { to: "/vault/projects"; label: string };
  /** Smaller actions, usually `HeaderAction`. */
  children?: React.ReactNode;
  action?: PageAction | undefined;
}>) {
  return (
    <>
      {/* Measured, because an open secret takes a third of the window. Not on a
          phone, where the floating button must not be held inside the header. */}
      <header className="@container sticky top-0 z-20 bg-background phone:@container-normal phone:pt-[env(safe-area-inset-top)]">
        <div className="flex h-(--header) items-center gap-2 px-(--gutter) phone:gap-1 phone:pr-2">
          {back && (
            <Link
              to={back.to}
              aria-label={back.label}
              title={back.label}
              className="-ml-2 inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-2 hover:text-foreground phone:-ml-3"
            >
              <ArrowLeft className="size-4 phone:size-6" />
            </Link>
          )}
          <h1 className="heading min-w-0 truncate text-lg">{title}</h1>
          {count !== undefined && (
            <span className="ml-1 self-center text-sm text-muted-foreground phone:hidden">
              {count}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2 phone:gap-0">
            {children}
            {action && (
              <Button
                variant="primary"
                loading={action.loading ?? false}
                onClick={action.onClick}
                className="phone:fixed phone:bottom-[calc(80px+env(safe-area-inset-bottom))] phone:right-4 phone:h-14 phone:rounded-2xl phone:text-base phone:shadow-[0_8px_24px_-6px_rgba(0,0,0,0.7)]"
              >
                {!action.loading && <action.icon />}
                {action.label}
              </Button>
            )}
          </div>
        </div>
      </header>
      <UnreadableNotice />
    </>
  );
}

/** A labelled button on a PC where it fits, an icon in the app bar on a phone. */
export function HeaderAction({
  label,
  icon: Icon,
  onClick,
  className,
}: Readonly<{ label: string; icon: LucideIcon; onClick: () => void; className?: string }>) {
  return (
    <Button
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "@max-[480px]:w-(--control) @max-[480px]:px-0 phone:size-12 phone:border-transparent phone:p-0 phone:text-muted-foreground phone:[&_svg]:size-6",
        className,
      )}
    >
      <Icon />
      <span className="@max-[480px]:hidden phone:hidden">{label}</span>
    </Button>
  );
}

/** Everything under the header of a page that is not a list. */
export function PageBody({
  children,
  className,
}: Readonly<{ children: React.ReactNode; className?: string }>) {
  return (
    <div className={cn("max-w-[720px] px-(--gutter) pb-10 pt-2 phone:pb-28", className)}>
      {children}
    </div>
  );
}
