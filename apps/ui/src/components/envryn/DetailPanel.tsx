import * as React from "react";
import { ArrowLeft, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Details of the selected row: a column beside the list on a PC, a screen of
 * its own on a phone.
 */
export function DetailPanel({
  title,
  label,
  mono,
  onClose,
  footer,
  className,
  children,
}: Readonly<{
  title: string;
  label: string;
  mono?: boolean;
  onClose: () => void;
  footer?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}>) {
  return (
    <aside
      aria-label={label}
      className={cn(
        "flex w-[340px] shrink-0 flex-col border-l border-border bg-surface phone:fixed phone:inset-0 phone:z-40 phone:w-full phone:border-0 phone:bg-background phone:pt-[env(safe-area-inset-top)]",
        className,
      )}
    >
      <div className="flex min-h-(--header) shrink-0 items-center gap-2 py-2 pl-5 pr-3 phone:flex-row-reverse phone:pl-1 phone:pr-4">
        <h2
          className={cn(
            "min-w-0 flex-1 text-base font-semibold [overflow-wrap:anywhere]",
            mono ? "font-mono text-sm phone:text-base" : "phone:heading phone:text-lg",
          )}
        >
          {title}
        </h2>
        <button
          type="button"
          aria-label="Close details"
          title="Close details"
          // Android's Back button looks for this. See lib/back-button.ts.
          data-back-closes
          onClick={onClose}
          className="inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-3 hover:text-foreground phone:size-12"
        >
          <X className="size-4 phone:hidden" />
          <ArrowLeft className="hidden size-6 phone:block" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-5 phone:px-4">
        {children}
      </div>
      {footer && (
        <div className="flex shrink-0 gap-2 border-t border-border px-5 py-3 phone:px-4 phone:pb-[calc(12px+env(safe-area-inset-bottom))] [&>*]:flex-1">
          {footer}
        </div>
      )}
    </aside>
  );
}
