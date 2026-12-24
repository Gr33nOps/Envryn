import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Check, Copy, Laptop, Pencil, Plus, Smartphone, X } from "lucide-react";
import { toast } from "sonner";
import { type Device } from "@/lib/envryn-data";
import * as ipc from "@/lib/ipc";
import { useDevices, useRenameDevice, useRevokeDevice } from "@/lib/use-vault";
import {
  Button,
  ConfirmDialog,
  DetailRow,
  Field,
  IconButton,
  Input,
  Modal,
  StatusLabel,
} from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/devices")({
  component: TrustedDevices,
});

function deviceIcon(name: string) {
  return name.toLowerCase().includes("android") ? Smartphone : Laptop;
}

function statusTone(status: Device["status"]) {
  if (status === "Trusted") return "success" as const;
  if (status === "Syncing") return "syncing" as const;
  return "neutral" as const;
}

/**
 * Manual-code pairing, driven by real IPC. This device always plays the
 * "host" role here (it listens; the other device dials in) -- the
 * complementary "join" role (a brand-new install pairing *into* an existing
 * vault) lives on the first-run screen instead (`apps/ui/src/routes/index.tsx`),
 * since a device with no vault yet cannot reach this page at all.
 */
type PairingStage = "waiting" | "found" | "confirming" | "error";

function usePairingSession(onPaired: () => void) {
  const [open, setOpen] = React.useState(false);
  const [stage, setStage] = React.useState<PairingStage>("waiting");
  const [host, setHost] = React.useState<ipc.PairingHostStarted | null>(null);
  const [sas, setSas] = React.useState<ipc.PairingSasReady | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState("");
  const unlistenRef = React.useRef<(() => void) | null>(null);
  /** Goes up with every start and stop, so a slow start can tell it is out of date. */
  const attempt = React.useRef(0);
  const running = React.useRef(false);

  /** Stop listening, and tell the core to stop accepting a device. */
  const stop = React.useCallback(() => {
    attempt.current += 1;
    unlistenRef.current?.();
    unlistenRef.current = null;
    if (running.current) void ipc.pairingCancel().catch(() => undefined);
    running.current = false;
  }, []);

  React.useEffect(() => stop, [stop]);

  const start = React.useCallback(async () => {
    setOpen(true);
    setStage("waiting");
    setHost(null);
    setSas(null);
    setError(null);
    setPassword("");
    stop();
    const current = attempt.current;
    try {
      const unlisten = await ipc.listenPairingEvents({
        onSasReady: (event) => {
          setSas(event);
          setStage("found");
        },
        onFailed: (event) => {
          running.current = false;
          setPassword("");
          setError(event.message);
          setStage("error");
        },
        onComplete: () => {
          running.current = false;
          stop();
          setPassword("");
          setOpen(false);
          toast("Device paired");
          onPaired();
        },
      });
      if (attempt.current !== current) {
        unlisten();
        return;
      }
      unlistenRef.current = unlisten;
      running.current = true;
      const info = await ipc.pairingHostStart();
      if (attempt.current === current) setHost(info);
    } catch (err) {
      if (attempt.current !== current) return;
      setError(err instanceof ipc.IpcError ? err.message : "Could not start pairing.");
      setStage("error");
    }
  }, [onPaired, stop]);

  const cancel = React.useCallback(() => {
    stop();
    setPassword("");
    setOpen(false);
  }, [stop]);

  const confirm = React.useCallback(async () => {
    setStage("confirming");
    try {
      await ipc.pairingConfirm(password);
      // Outcome arrives as a pairing://complete or pairing://failed event.
    } catch (err) {
      setError(err instanceof ipc.IpcError ? err.message : "Could not confirm pairing.");
      setStage("error");
    }
  }, [password]);

  return { open, stage, host, sas, error, password, setPassword, start, cancel, confirm };
}

function PairingModalFooter({
  stage,
  password,
  onCancel,
  onRetry,
}: Readonly<{
  stage: PairingStage;
  password: string;
  onCancel: () => void;
  onRetry: () => void;
}>) {
  if (stage === "found" || stage === "confirming") {
    return (
      <>
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="primary"
          loading={stage === "confirming"}
          type="submit"
          disabled={password.length === 0}
        >
          <Check />
          Trust device
        </Button>
      </>
    );
  }
  if (stage === "error") {
    return (
      <>
        <Button onClick={onCancel}>Close</Button>
        <Button variant="primary" onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  }
  return <Button onClick={onCancel}>Cancel</Button>;
}

function CodeBox({
  label,
  code,
  children,
}: Readonly<{ label: string; code: string | undefined; children?: React.ReactNode }>) {
  return (
    <div className="w-full rounded-md border border-border bg-background px-3 py-4 text-center">
      <div className="text-[11px] uppercase tracking-[0.08em] text-subtle-foreground">{label}</div>
      <div className="mt-1 select-text font-mono text-[24px] tracking-[0.2em]">
        {code ?? "······"}
      </div>
      <div className="mt-1 break-all font-mono text-[11.5px] text-muted-foreground">{children}</div>
    </div>
  );
}

function TrustedDevices() {
  const devicesQuery = useDevices();
  const devices = React.useMemo(() => devicesQuery.data ?? [], [devicesQuery.data]);
  const renameDevice = useRenameDevice();
  const revokeDevice = useRevokeDevice();

  const [detail, setDetail] = React.useState<Device | null>(null);
  const [revoking, setRevoking] = React.useState<Device | null>(null);
  const [renaming, setRenaming] = React.useState(false);
  const [name, setName] = React.useState("");

  const pairing = usePairingSession(() => void devicesQuery.refetch());

  function openDetails(device: Device) {
    setDetail(device);
    setName(device.name);
    setRenaming(false);
  }

  // The list refetches after a rename/revoke; keep the open detail panel in
  // sync with whichever row it currently points at, and close it if that
  // device was just revoked.
  React.useEffect(() => {
    if (!detail) return;
    const fresh = devices.find((d) => d.id === detail.id);
    if (fresh && fresh !== detail) setDetail(fresh);
    else if (!fresh && devicesQuery.isFetched) setDetail(null);
  }, [devices, detail, devicesQuery.isFetched]);

  async function copyFingerprint() {
    if (!detail) return;
    try {
      // Not a secret, so it stays on the clipboard like any other text.
      await navigator.clipboard.writeText(detail.fingerprint);
      toast("Fingerprint copied");
    } catch {
      toast("The fingerprint could not be copied");
    }
  }

  async function saveRename() {
    if (!detail) return;
    const nextName = name.trim() || detail.name;
    try {
      await renameDevice.mutateAsync({ deviceId: detail.deviceId, name: nextName });
      setRenaming(false);
      toast("Device name updated");
    } catch (err) {
      toast(err instanceof ipc.IpcError ? err.message : "Could not rename that device.");
    }
  }

  async function confirmRevoke() {
    if (!revoking) return;
    try {
      await revokeDevice.mutateAsync(revoking.deviceId);
      setDetail(null);
      setRevoking(null);
      toast("Device access removed");
    } catch (err) {
      toast(err instanceof ipc.IpcError ? err.message : "Could not revoke that device.");
    }
  }

  return (
    <div className="min-h-full bg-background">
      <div className="content-wrap content-wrap--narrow">
        <header className="page-hero">
          <div>
            <p className="breadcrumb">
              Vault <span>/</span> Devices
            </p>
            <h1 className="mt-3 text-[22px] font-semibold tracking-[-0.035em]">Trusted devices</h1>
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">
              Only devices you approve can connect to this vault.
            </p>
          </div>
          <Button variant="primary" size="lg" onClick={() => void pairing.start()}>
            <Plus />
            Pair a device
          </Button>
        </header>

        <div className="mb-3 flex items-center justify-between border-y border-border/70 py-2.5 text-[11.5px] text-muted-foreground">
          <span>
            {devices.length} approved device{devices.length === 1 ? "" : "s"}
          </span>
          <span>Review access regularly</span>
        </div>

        <div className={detail ? "grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]" : "grid gap-4"}>
          <div className="overflow-hidden rounded-lg border border-border bg-surface">
            {devicesQuery.isError ? (
              <div role="alert" className="px-4 py-8 text-center text-[12px] text-destructive">
                Your devices could not be loaded.
              </div>
            ) : devices.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12px] text-subtle-foreground">
                No devices paired yet. Pair one to start syncing.
              </div>
            ) : (
              devices.map((device) => {
                const Icon = deviceIcon(device.name);
                const selected = detail?.id === device.id;
                return (
                  <button
                    type="button"
                    key={device.id}
                    onClick={() => openDetails(device)}
                    aria-expanded={selected}
                    className={`device-row group flex w-full items-center gap-3 border-b border-border/60 px-4 py-3.5 text-left transition-colors last:border-0 ${selected ? "bg-surface-3 shadow-[inset_2px_0_0_var(--primary)]" : "hover:bg-surface-2/65"}`}
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2 text-muted-foreground">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">
                        {device.name}
                      </span>
                      <span className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                        <StatusLabel tone={statusTone(device.status)}>{device.status}</StatusLabel>
                        <span>Last seen {device.lastSync}</span>
                      </span>
                    </span>
                    <span className="hidden text-right md:block">
                      <span className="block font-mono text-[11px] text-muted-foreground">
                        {device.fingerprint.slice(0, 14)}...
                      </span>
                      <span className="mt-1 block text-[11px] text-subtle-foreground">
                        {device.deviceId}
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] text-subtle-foreground transition-colors group-hover:text-foreground">
                      Details
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {detail ? (
            <aside className="device-detail-panel flex min-h-[390px] flex-col rounded-lg border border-border bg-surface">
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-surface-2 text-muted-foreground">
                    {React.createElement(deviceIcon(detail.name), {
                      className: "size-3.5",
                    })}
                  </span>
                  <span className="text-[12.5px] font-medium">{detail.name}</span>
                </div>
                <IconButton label="Close details" onClick={() => setDetail(null)}>
                  <X />
                </IconButton>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
                {renaming ? (
                  <Field label="Device name">
                    <form
                      className="flex gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void saveRename();
                      }}
                    >
                      <Input
                        value={name}
                        autoFocus
                        onChange={(event) => setName(event.target.value)}
                      />
                      <Button type="submit" variant="primary" loading={renameDevice.isPending}>
                        Save
                      </Button>
                    </form>
                  </Field>
                ) : (
                  <div className="flex items-center justify-between">
                    <DetailRow label="Device" value={detail.name} />
                    <Button size="sm" onClick={() => setRenaming(true)}>
                      <Pencil />
                      Rename
                    </Button>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-4">
                  <DetailRow
                    label="Status"
                    value={
                      <StatusLabel tone={statusTone(detail.status)}>{detail.status}</StatusLabel>
                    }
                  />
                  <DetailRow label="Last seen" value={detail.lastSync} />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <DetailRow label="Added" value={detail.added} />
                  <DetailRow label="Device ID" value={detail.deviceId} mono />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-subtle-foreground">
                      Full fingerprint
                    </span>
                    <Button size="sm" onClick={() => void copyFingerprint()}>
                      <Copy />
                      Copy
                    </Button>
                  </div>
                  <div className="break-all rounded-md border border-input bg-background px-2.5 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {detail.fingerprint}
                  </div>
                </div>
              </div>
              <div className="border-t border-border px-4 py-3">
                <Button variant="danger" size="block" onClick={() => setRevoking(detail)}>
                  Revoke device
                </Button>
              </div>
            </aside>
          ) : null}
        </div>
      </div>

      <Modal
        open={pairing.open}
        onOpenChange={(open) => !open && pairing.cancel()}
        keepOpen
        {...(pairing.stage === "found" ? { onSubmit: () => void pairing.confirm() } : {})}
        title="Pair a device"
        description={
          pairing.stage === "found" || pairing.stage === "confirming"
            ? "Check that this is your device before you trust it."
            : "On the other device, open Envryn, choose “Join an existing vault”, and enter this."
        }
        footer={
          <PairingModalFooter
            stage={pairing.stage}
            password={pairing.password}
            onCancel={pairing.cancel}
            onRetry={() => void pairing.start()}
          />
        }
      >
        {pairing.stage === "error" ? (
          <div role="alert" className="py-4 text-center">
            <p className="text-[12.5px]">Pairing didn't complete.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              {pairing.error ?? "Something went wrong."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            {pairing.stage === "waiting" ? (
              <>
                <CodeBox label="Pairing code" code={pairing.host?.code}>
                  {pairing.host ? (
                    <span className="select-text">
                      {pairing.host.address}:{pairing.host.port}
                    </span>
                  ) : null}
                </CodeBox>
                <p role="status" className="text-[11.5px] text-muted-foreground">
                  Waiting for the other device...
                </p>
              </>
            ) : (
              <>
                {/* Only one of the two codes is ever on screen. Comparing the
                    wrong one would defeat the check. */}
                <CodeBox label="Verification code" code={pairing.sas?.sas}>
                  {pairing.sas?.peer_fingerprint_display}
                </CodeBox>
                <p
                  role="status"
                  className="max-w-[38ch] text-center text-[12px] text-muted-foreground"
                >
                  {pairing.sas?.peer_device_id} wants to join. Trust it only if it shows this same
                  code.
                </p>
                <div className="w-full">
                  <Field label="Your current master password">
                    <Input
                      type="password"
                      autoFocus
                      value={pairing.password}
                      onChange={(event) => pairing.setPassword(event.target.value)}
                    />
                  </Field>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke ${revoking?.name}?`}
        body="It will stop syncing, but it keeps the copy of the vault it already has, and its own master password still opens that copy. If the device was lost or stolen, replace the keys and passwords in your vault."
        confirmLabel="Revoke device"
        onConfirm={() => void confirmRevoke()}
      />
    </div>
  );
}
