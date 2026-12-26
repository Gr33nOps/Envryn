import { cn } from "@/lib/utils";

/** The Envryn mark, in the current text colour. Size it with a class. */
export function LogoMark({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      viewBox="34 0 444 512"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0 select-none text-primary", className)}
    >
      <path
        d="M256 29 449 141v230L256 483 63 371V141Z"
        stroke="currentColor"
        strokeWidth="57"
        strokeLinejoin="round"
      />
      <circle cx="256" cy="302" r="50" fill="currentColor" />
      <path d="M227 330h58v130h-58z" fill="currentColor" />
    </svg>
  );
}

export function Wordmark({ className }: Readonly<{ className?: string }>) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <LogoMark className="h-4" />
      <span className="heading text-sm leading-none text-foreground">Envryn</span>
    </div>
  );
}
