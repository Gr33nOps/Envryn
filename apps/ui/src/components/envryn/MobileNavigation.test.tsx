import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavigation } from "./MobileNavigation";

const controls = vi.hoisted(() => ({
  conflicts: [] as unknown[],
  path: "/vault",
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: React.PropsWithChildren<{ to: string }>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouterState: () => controls.path,
}));

vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ children, open }: React.PropsWithChildren<{ open: boolean }>) => (
    <div data-open={open}>{children}</div>
  ),
  DrawerClose: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DrawerContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DrawerDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
  DrawerTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
}));

vi.mock("@/lib/use-vault", () => ({
  useConflicts: () => ({ data: controls.conflicts }),
}));

beforeEach(() => {
  controls.conflicts = [];
  controls.path = "/vault";
});

describe("MobileNavigation", () => {
  it("marks the exact vault route active", () => {
    render(<MobileNavigation onLock={() => {}} />);
    expect(screen.getByRole("link", { name: "Secrets" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Projects" })).not.toHaveAttribute("aria-current");
  });

  it("opens the sheet with the other pages and the lock", () => {
    const onLock = vi.fn();
    render(<MobileNavigation onLock={onLock} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    for (const page of ["Sync", "Backup", "Settings"]) {
      expect(screen.getByRole("link", { name: page })).toHaveAttribute(
        "href",
        `/vault/${page.toLowerCase()}`,
      );
    }
    fireEvent.click(screen.getByRole("button", { name: /Lock vault/ }));
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it("says how many edits are waiting for a decision", () => {
    controls.conflicts = [{}, {}];
    render(<MobileNavigation onLock={() => {}} />);
    expect(screen.getByRole("link", { name: /Sync/ })).toHaveTextContent("2 to review");
  });

  it("uses prefix matching for a nested primary route", () => {
    controls.path = "/vault/projects/acme";
    render(<MobileNavigation onLock={() => {}} />);
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
  });
});
