import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Secret } from "@/lib/envryn-data";
import { SecretPanel } from "./SecretPanel";

const revealRecord = vi.hoisted(() => vi.fn());

vi.mock("./vault-context", () => ({
  useVaultUI: () => ({ select: vi.fn(), openEdit: vi.fn() }),
}));
vi.mock("@/lib/use-vault", () => ({ useDeleteSecret: () => ({ mutateAsync: vi.fn() }) }));
vi.mock("@/lib/vault-actions", () => ({ copySecret: vi.fn(), copyValue: vi.fn() }));
vi.mock("@/lib/vault-repository", async () => ({
  ...(await vi.importActual<typeof import("@/lib/vault-repository")>("@/lib/vault-repository")),
  tauriVaultRepository: { revealSecretRecord: revealRecord },
}));

const secret = (id: string, updatedMs = 1) =>
  ({
    id,
    name: id,
    type: "API Key",
    project: "p",
    environment: "—",
    updated: "",
    created: "",
    updatedMs,
  }) as Secret;

beforeEach(() => revealRecord.mockReset());

describe("SecretPanel", () => {
  it("never shows a value that arrives after another secret was opened", async () => {
    let finish = (_: unknown) => {};
    revealRecord.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<SecretPanel key="A" secret={secret("A")} />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
    rerender(<SecretPanel key="B" secret={secret("B")} />);
    finish({ payload: { kind: "ApiKey", value: "VALUE_OF_A" }, notes: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("VALUE_OF_A")).not.toBeInTheDocument();
  });

  it("shows notes with the value, and hides both when the secret changes", async () => {
    revealRecord.mockResolvedValue({
      payload: { kind: "ApiKey", value: "VALUE" },
      notes: "rotate monthly",
    });
    const { rerender } = render(<SecretPanel key="A" secret={secret("A")} />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
    expect(await screen.findByText("VALUE")).toBeInTheDocument();
    expect(screen.getByText("rotate monthly")).toBeInTheDocument();
    rerender(<SecretPanel key="A" secret={secret("A", 2)} />);
    await waitFor(() => expect(screen.queryByText("VALUE")).not.toBeInTheDocument());
  });
});
