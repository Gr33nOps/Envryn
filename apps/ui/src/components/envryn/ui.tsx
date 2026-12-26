import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { VariantProps } from "class-variance-authority";
import { X, Search, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button-styles";

/* ------------------------------------------------------------------ Button */

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  loading,
  children,
  disabled,
  type = "button",
  ...props
}: Readonly<ButtonProps>) {
  return (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && (
        <span className="size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
      )}
      {children}
    </button>
  );
}

export function IconButton({
  className,
  label,
  type = "button",
  children,
  ...props
}: Readonly<React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>) {
  return (
    <Tooltip content={label}>
      <button
        type={type}
        aria-label={label}
        className={cn(
          "inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-3 hover:text-foreground active:bg-surface-3 disabled:opacity-40 [&_svg]:size-4 phone:[&_svg]:size-5",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/* ------------------------------------------------------------------- Input */

/** Ties whatever control a `Field` holds to its label, and to its hint or error. */
const FieldContext = React.createContext<{ labelId?: string; messageId?: string }>({});

function useFieldProps(props: React.AriaAttributes) {
  const { labelId, messageId } = React.useContext(FieldContext);
  return {
    "aria-labelledby": props["aria-label"] ? undefined : (props["aria-labelledby"] ?? labelId),
    "aria-describedby": props["aria-describedby"] ?? messageId,
  };
}

/** A small action in the middle of text or beside a label. */
export function TextButton({
  className,
  ...props
}: Readonly<React.ButtonHTMLAttributes<HTMLButtonElement>>) {
  return (
    <button
      type="button"
      className={cn(
        // Padding pulled back by a margin: easier to hit without moving the text.
        "-my-1 rounded-sm py-1 text-sm font-semibold text-success underline-offset-4 hover:underline disabled:opacity-50 phone:-mx-2 phone:-my-3 phone:px-2 phone:py-3",
        className,
      )}
      {...props}
    />
  );
}

/** What every field looks like: a visible edge, and a green one while it has focus. */
const fieldStyles =
  "w-full rounded-md border border-input bg-chrome px-2.5 text-sm text-foreground transition-colors placeholder:text-subtle-foreground hover:border-subtle-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50 phone:px-3.5 phone:text-base";

const invalidStyles =
  "border-destructive hover:border-destructive focus:border-destructive focus:ring-destructive";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; mono?: boolean }
>(function Input({ className, invalid, mono, ...props }, ref) {
  const fieldProps = useFieldProps(props);
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        fieldStyles,
        "h-(--control)",
        mono && "font-mono placeholder:font-sans",
        invalid && invalidStyles,
        className,
      )}
      {...props}
      {...fieldProps}
    />
  );
});

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }
>(function Textarea({ className, invalid, ...props }, ref) {
  const fieldProps = useFieldProps(props);
  return (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      className={cn(
        fieldStyles,
        "py-2 font-mono placeholder:font-sans",
        invalid && invalidStyles,
        className,
      )}
      {...props}
      {...fieldProps}
    />
  );
});

/** An error that is about the whole form rather than one field. Announced when it appears. */
export function FormError({ children }: Readonly<{ children: React.ReactNode }>) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function FieldMessage({
  id,
  error,
  hint,
}: Readonly<{ id: string; error?: string | undefined; hint?: string | undefined }>) {
  if (error) {
    return (
      <p id={id} role="alert" className="text-xs text-destructive">
        {error}
      </p>
    );
  }
  if (hint) {
    return (
      <p id={id} className="text-xs text-subtle-foreground">
        {hint}
      </p>
    );
  }
  return null;
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: Readonly<{
  label: React.ReactNode;
  hint?: string | undefined;
  error?: string | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}>) {
  const labelId = React.useId();
  const messageId = React.useId();
  const hasMessage = Boolean(error || hint);
  const context = React.useMemo(
    () => (hasMessage ? { labelId, messageId } : { labelId }),
    [hasMessage, labelId, messageId],
  );
  return (
    <div className={cn("space-y-1.5", className)}>
      <div id={labelId} className="text-sm font-semibold text-foreground">
        {label}
      </div>
      <FieldContext.Provider value={context}>{children}</FieldContext.Provider>
      <FieldMessage id={messageId} error={error} hint={hint} />
    </div>
  );
}

export function SearchField({
  className,
  ...props
}: Readonly<React.InputHTMLAttributes<HTMLInputElement>>) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle-foreground phone:left-3.5 phone:size-5" />
      <input
        type="search"
        aria-label={props["aria-label"] ?? props.placeholder}
        className={cn(fieldStyles, "h-(--control) pl-8 phone:pl-11")}
        {...props}
      />
    </div>
  );
}

export function Select({
  className,
  children,
  quiet = false,
  ...props
}: Readonly<
  React.SelectHTMLAttributes<HTMLSelectElement> & {
    /** For filters above a list, which on a phone are plain text to tap. */
    quiet?: boolean;
  }
>) {
  const fieldProps = useFieldProps(props);
  return (
    <div className={cn("relative", className)}>
      <select
        className={cn(
          fieldStyles,
          "h-(--control) cursor-pointer appearance-none truncate pr-8 phone:pr-10",
          quiet &&
            "phone:h-(--control-sm) phone:border-transparent phone:bg-transparent phone:pl-2 phone:pr-7 phone:text-sm phone:text-muted-foreground",
        )}
        {...props}
        {...fieldProps}
      >
        {children}
      </select>
      <ChevronDown
        className={cn(
          "pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle-foreground",
          quiet ? "phone:right-1.5" : "phone:right-3.5",
        )}
      />
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  label,
}: Readonly<{
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  label: string;
}>) {
  return (
    <SwitchPrimitive.Root
      aria-label={label}
      checked={checked}
      onCheckedChange={onCheckedChange}
      // The ::after makes the whole 48px around it answer a finger.
      className="relative h-6 w-11 shrink-0 rounded-full border border-input bg-chrome transition-colors data-[state=checked]:border-primary data-[state=checked]:bg-primary phone:h-8 phone:w-13 phone:after:absolute phone:after:-inset-2 phone:after:content-['']"
    >
      <SwitchPrimitive.Thumb className="block size-4 translate-x-[3px] rounded-full bg-muted-foreground transition-transform data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-primary-foreground phone:size-5.5 phone:translate-x-1 phone:data-[state=checked]:translate-x-[25px]" />
    </SwitchPrimitive.Root>
  );
}

/* ----------------------------------------------------------------- Filters */

/**
 * One choice out of a few, all on show. On a phone the row scrolls sideways
 * under the thumb instead of wrapping.
 */
export function Chips({
  items,
  value,
  onChange,
  label,
  className,
}: Readonly<{
  items: { value: string; label: string; count?: number }[];
  value: string;
  onChange: (v: string) => void;
  label: string;
  className?: string;
}>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "scrollbar-none flex items-center gap-1 overflow-x-auto phone:gap-2",
        className,
      )}
    >
      {items.map((item) => (
        <button
          type="button"
          key={item.value}
          onClick={() => onChange(item.value)}
          aria-pressed={value === item.value}
          className={cn(
            "h-(--control-sm) shrink-0 rounded-full px-3 text-sm font-semibold transition-colors focus-visible:-outline-offset-2 phone:border phone:px-4",
            value === item.value
              ? "border-transparent bg-foreground text-background"
              : "border-border-strong text-muted-foreground hover:bg-surface-2 hover:text-foreground",
          )}
        >
          {item.label}
          {item.count !== undefined && <span className="ml-1.5 font-normal">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ Status */

export function StatusDot({
  tone = "neutral",
  className,
}: Readonly<{
  tone?: "success" | "warning" | "danger" | "neutral" | "syncing";
  className?: string;
}>) {
  return (
    <span
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        tone === "success" && "bg-success",
        tone === "warning" && "bg-warning",
        tone === "danger" && "bg-destructive",
        tone === "neutral" && "bg-subtle-foreground",
        tone === "syncing" && "bg-info",
        className,
      )}
    />
  );
}

export function StatusLabel({
  tone,
  children,
}: Readonly<{
  tone: "success" | "warning" | "danger" | "neutral" | "syncing";
  children: React.ReactNode;
}>) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 text-sm",
        tone === "success" && "text-success",
        tone === "warning" && "text-warning",
        tone === "danger" && "text-destructive",
        tone === "syncing" && "text-info",
        tone === "neutral" && "text-muted-foreground",
      )}
    >
      <StatusDot tone={tone} />
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------- Modal */

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = "sm:max-w-[420px]",
  onSubmit,
  keepOpen = false,
  closeButton = true,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
  /** Makes the dialog a form, so Enter works. Give its main button `type="submit"`. */
  onSubmit?: () => void;
  /**
   * Ignore clicks beside the dialog. For dialogs holding typed-in work, which
   * one stray click would throw away. Escape and Cancel still close them.
   */
  keepOpen?: boolean;
  /** A yes-or-no question already has Cancel, and its title needs the room. */
  closeButton?: boolean;
}>) {
  const content = (
    <>
      {children && (
        <div className="envryn-modal-body min-h-0 overflow-y-auto overscroll-contain px-5 pb-5 pt-1">
          {children}
        </div>
      )}
      {footer && (
        <div
          className={
            // Reversed wrapping: when both buttons cannot share a line on a phone,
            // the main one is on top.
            "envryn-modal-footer flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3 phone:flex-wrap-reverse phone:pb-[calc(12px+env(safe-area-inset-bottom))] phone:[&>button]:flex-auto"
          }
        >
          {footer}
        </div>
      )}
    </>
  );
  // Android WebView can preserve desktop utility transforms inside a portal
  // even after its responsive styles have switched. Give Android dialogs
  // their geometry directly so a sheet can never be centred half off-screen.
  const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          onInteractOutside={(event) => {
            if (keepOpen) event.preventDefault();
          }}
          style={
            isAndroid
              ? {
                  top: "auto",
                  right: 0,
                  bottom: 0,
                  left: 0,
                  width: "100vw",
                  maxWidth: "100vw",
                  margin: 0,
                  transform: "none",
                  translate: "none",
                }
              : undefined
          }
          className={cn(
            // `flex max-h-[...] flex-col` + a scrolling body cap the desktop
            // dialog to the viewport so a tall form (many fields) can never
            // overflow the top on a short window -- the mobile bottom-sheet
            // rules in styles.css already do this; this is the desktop half.
            "envryn-modal fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-1rem)] w-full -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border border-border-strong bg-surface shadow-[0_24px_64px_-16px_rgba(0,0,0,0.7)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98 phone:inset-x-0 phone:bottom-0 phone:top-auto phone:m-0 phone:max-h-[92dvh] phone:max-w-none phone:rounded-b-none phone:rounded-t-[20px] phone:border-x-0 phone:border-b-0",
            width,
            "phone:max-w-none",
          )}
        >
          <div className="envryn-modal-header flex shrink-0 items-start justify-between gap-4 px-5 pb-3 pt-4">
            <div>
              <DialogPrimitive.Title className="heading text-base [overflow-wrap:anywhere] phone:text-lg">
                {title}
              </DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="mt-1 max-w-[60ch] text-sm text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              )}
            </div>
            {closeButton && (
              <DialogPrimitive.Close asChild>
                <button
                  type="button"
                  aria-label="Close"
                  className="-mr-2 -mt-1 inline-flex size-(--control-sm) shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-3 hover:text-foreground"
                >
                  <X className="size-4 phone:size-5" />
                </button>
              </DialogPrimitive.Close>
            )}
          </div>
          {onSubmit ? (
            <form
              noValidate
              className="flex min-h-0 flex-auto flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              {content}
            </form>
          ) : (
            content
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
  destructive = true,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  destructive?: boolean;
}>) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      closeButton={false}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant={destructive ? "dangerSolid" : "primary"}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}

/* ----------------------------------------------------------------- Tooltip */

export function Tooltip({
  content,
  children,
  side = "top",
}: Readonly<{
  content: string;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}>) {
  return (
    <TooltipPrimitive.Provider delayDuration={350}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={5}
            className="z-50 rounded-md bg-surface-3 px-2 py-1 text-xs text-foreground shadow-lg phone:hidden"
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

/* -------------------------------------------------------------- Structural */

export function EmptyState({
  title,
  body,
  action,
}: Readonly<{
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
}>) {
  return (
    <div className="flex flex-col items-center px-6 py-[14vh] text-center">
      <p className="heading text-lg [overflow-wrap:anywhere]">{title}</p>
      {body && <p className="mt-1.5 max-w-[42ch] text-sm text-muted-foreground">{body}</p>}
      {action && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>
      )}
    </div>
  );
}

export function SettingsRow({
  label,
  description,
  control,
}: Readonly<{
  label: string;
  description?: string;
  control: React.ReactNode;
}>) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-6 border-b border-border py-2.5 last:border-0 phone:min-h-16 phone:gap-4 phone:py-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold phone:text-base">{label}</p>
        {description && (
          <p className="mt-0.5 max-w-[62ch] text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/** Name on the left, value on the right. Goes inside a `<dl>`. */
export function DetailRow({
  label,
  value,
  mono,
}: Readonly<{
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}>) {
  return (
    <div className="flex gap-4 py-1.5 text-sm phone:py-2.5">
      <dt className="w-24 shrink-0 text-muted-foreground phone:w-28">{label}</dt>
      <dd className={cn("min-w-0 flex-1 [overflow-wrap:anywhere]", mono && "font-mono")}>
        {value}
      </dd>
    </div>
  );
}
