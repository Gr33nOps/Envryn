import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Secret } from "@/lib/envryn-data";
import { SecretList } from "./SecretList";

const controls = vi.hoisted(() => ({
  select: vi.fn(),
  openEdit: vi.fn(),
  setVisible: vi.fn(),
  copy: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./vault-context", () => ({
  useVaultUI: () => ({
    selected: null,
    select: controls.select,
    openEdit: controls.openEdit,
    setVisible: controls.setVisible,
  }),
}));

vi.mock("@/lib/use-vault", () => ({
  useDeleteSecret: () => ({ mutateAsync: controls.remove }),
}));

vi.mock("@/lib/vault-actions", () => ({
  copyValue: vi.fn(),
  copySecret: (...args: unknown[]) => controls.copy(...args),
}));

const items = [
  {
    id: "one",
    name: "STRIPE_KEY",
    project: "payments",
    environment: "Production",
    type: "API Key",
    provider: "Stripe",
    tags: ["billing"],
    updated: "Today",
    damaged: true,
  },
  {
    id: "two",
    name: "Untitled note",
    project: "general",
    environment: "—",
    type: "Note",
    updated: "Yesterday",
  },
] as Secret[];

beforeEach(() => {
  controls.select.mockClear();
  controls.openEdit.mockClear();
  controls.setVisible.mockClear();
  controls.copy.mockClear();
  controls.remove.mockClear();
});

describe("SecretList", () => {
  it("renders production and empty-environment states and exposes accessible selection", () => {
    render(<SecretList items={items} />);
    expect(screen.getByText("Production")).toBeInTheDocument();
    expect(screen.getByText("No environment")).toBeInTheDocument();
    expect(screen.getByLabelText("Needs review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open STRIPE_KEY details" }));
    expect(controls.select).toHaveBeenCalledWith(items[0]);
  });

  it("copies by ID, without the value ever reaching the list", () => {
    render(<SecretList items={items.slice(0, 1)} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy secret" }));
    expect(controls.copy).toHaveBeenCalledWith("one");
  });

  it("reports the rows on screen, in order, and clears them when it goes away", () => {
    const { unmount } = render(<SecretList items={items} />);
    expect(controls.setVisible).toHaveBeenLastCalledWith(items);
    unmount();
    expect(controls.setVisible).toHaveBeenLastCalledWith([]);
  });

  it("offers reveal, copy, edit, and delete from the context menu", () => {
    render(<SecretList items={items.slice(0, 1)} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Open STRIPE_KEY details" }), {
      clientX: 20,
      clientY: 30,
    });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Reveal details",
      "Copy value",
      "Edit secret",
      "Delete secret",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit secret" }));
    expect(controls.openEdit).toHaveBeenCalledWith(items[0]);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("opens the same menu from More actions, and drives it by keyboard", () => {
    render(<SecretList items={items.slice(0, 1)} />);
    const opener = screen.getByRole("button", { name: "More actions" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("menuitem", { name: "Reveal details" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "Delete secret" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("asks before deleting", async () => {
    render(<SecretList items={items.slice(0, 1)} />);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete secret" }));
    expect(controls.remove).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Delete secret" }));
    await waitFor(() => expect(controls.remove).toHaveBeenCalledWith("one"));
  });
});
