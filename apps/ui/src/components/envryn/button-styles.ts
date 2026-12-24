import { cva } from "class-variance-authority";

/** Shared by `Button` and by links that look like one. A link must not wrap a button. */
export const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md border text-[12.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-40 active:translate-y-px [&_svg]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-primary text-primary-foreground hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]",
        secondary:
          "border-border bg-surface text-foreground hover:bg-surface-2 hover:border-border-strong",
        ghost:
          "border-transparent bg-transparent text-muted-foreground hover:bg-surface-2 hover:text-foreground",
        danger:
          "border-destructive/40 bg-destructive-muted text-destructive hover:bg-destructive hover:text-destructive-foreground hover:border-destructive",
        link: "border-transparent bg-transparent text-primary hover:underline px-0",
      },
      size: {
        sm: "h-6 px-2",
        md: "h-7 px-2.5",
        lg: "h-8 px-3",
        block: "h-8 w-full px-3",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);
