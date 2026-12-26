import * as React from "react";
import { cn } from "@/lib/utils";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

const MARGIN = 8;

/**
 * One menu for a whole list, opened at a point.
 *
 * A menu component per row would mount a thousand of them for a thousand
 * secrets. The keyboard behaves as in any menu: arrows move, Escape and Tab
 * close, and focus goes back to where it was.
 */
export function ContextMenu({
  x,
  y,
  label,
  items,
  onClose,
}: Readonly<{ x: number; y: number; label: string; items: MenuItem[]; onClose: () => void }>) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState({ left: x, top: y });

  // Keep it on screen near an edge.
  React.useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    setPosition({
      left: Math.max(MARGIN, Math.min(x, window.innerWidth - box.width - MARGIN)),
      top: Math.max(MARGIN, Math.min(y, window.innerHeight - box.height - MARGIN)),
    });
  }, [x, y]);

  React.useEffect(() => {
    const opener = document.activeElement;
    const menu = ref.current;
    menu?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    return () => {
      // Only if focus was in the menu or fell out of it when it was removed.
      // An action may have moved it somewhere on purpose.
      const active = document.activeElement;
      if (active === document.body || menu?.contains(active)) {
        if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
      }
    };
  }, []);

  React.useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  function onKeyDown(event: React.KeyboardEvent) {
    // Nothing typed here is meant for the page's own shortcuts.
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
      return;
    }
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (index + 1) % buttons.length,
      ArrowUp: (index - 1 + buttons.length) % buttons.length,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className="fixed z-[60] min-w-[176px] rounded-lg border border-border-strong bg-surface-2 p-1 shadow-[0_16px_32px_-12px_rgba(0,0,0,0.8)] outline-none phone:min-w-[208px]"
      style={position}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={cn(
            "flex h-7 w-full items-center rounded-[5px] px-2.5 text-left text-sm outline-none hover:bg-surface-3 focus-visible:bg-surface-3 phone:h-12 phone:px-4 phone:text-base",
            item.danger && "text-destructive",
          )}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
