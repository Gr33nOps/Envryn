import { cva } from "class-variance-authority";

/** Shared by `Button` and by links that look like one. A link must not wrap a button. */
export const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-md border text-sm font-semibold transition-colors duration-100 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 phone:[&_svg]:size-5",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-active",
        secondary:
          "border-border-strong bg-transparent text-foreground hover:bg-surface-2 active:bg-surface-3",
        ghost:
          "border-transparent bg-transparent text-muted-foreground hover:bg-surface-2 hover:text-foreground active:bg-surface-3",
        danger:
          "border-destructive/50 bg-transparent text-destructive hover:bg-destructive-muted active:bg-destructive-muted",
        dangerSolid:
          "border-transparent bg-destructive text-destructive-foreground hover:brightness-110 active:brightness-95",
      },
      size: {
        sm: "h-(--control-sm) px-3",
        md: "h-(--control) px-3.5 phone:px-5",
        block: "h-(--control) w-full px-3.5",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);
