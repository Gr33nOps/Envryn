import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { lastSyncText, type Device } from "@/lib/envryn-data";
import * as ipc from "@/lib/ipc";
import { deviceIcon } from "@/lib/secret-icons";
import { useDevices, useRenameDevice, useRevokeDevice } from "@/lib/use-vault";
import { cn } from "@/lib/utils";
import { DetailPanel } from "@/components/envryn/DetailPanel";
import { PageHeader } from "@/components/envryn/PageHeader";
import {
  Button,
  ConfirmDialog,
  DetailRow,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
} from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/devices")({
  component: TrustedDevices,
});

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
    <div className="w-full rounded-lg bg-chrome px-4 py-5 text-center">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-1 select-text font-mono text-[34px] font-medium leading-tight tracking-[0.12em]">
        {code ?? "······"}
      </div>
      <div className="mt-1 break-all font-mono text-sm text-muted-foreground">{children}</div>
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

  const pairing = usePairingSession(() => {
    const known = new Set(devices.map((device) => device.id));
    void devicesQuery.refetch().then(({ data }) => {
      // Straight on to naming it, while it is clear which device this is.
      const added = data?.find((device) => !device.named && !known.has(device.id));
      if (added) openDetails(added);
    });
  });

  function openDetails(device: Device) {
    setDetail(device);
    setName(device.named ? device.name : "");
    setRenaming(!device.named);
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
    const nextName = name.trim();
    if (!nextName) {
      setRenaming(false);
      return;
    }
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

  const pair = () => void pairing.start();
  const close = () => setDetail(null);

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <PageHeader
          title="Devices"
          count={devices.length || undefined}
          action={
            devices.length > 0 ? { label: "Pair a device", icon: Plus, onClick: pair } : undefined
          }
        />

        {devicesQuery.isError ? (
          <EmptyState
            title="Your devices could not be loaded"
            action={<Button onClick={() => void devicesQuery.refetch()}>Try again</Button>}
          />
        ) : devicesQuery.isFetched && devices.length === 0 ? (
          <EmptyState
            title="No devices paired yet"
            body="Pair your phone or another PC to keep this vault on both. They sync directly over your own network."
            action={
              <Button variant="primary" onClick={pair}>
                <Plus />
                Pair a device
              </Button>
            }
          />
        ) : (
          <ul className="phone:pb-24">
            {devices.map((device) => {
              const Icon = deviceIcon(device.name);
              const selected = detail?.id === device.id;
              return (
                <li key={device.id}>
                  <button
                    type="button"
                    onClick={() => (selected ? close() : openDetails(device))}
                    aria-expanded={selected}
                    className={cn(
                      "flex min-h-12 w-full items-center gap-3 border-b border-border/70 px-(--gutter) py-2 text-left text-sm transition-colors focus-visible:-outline-offset-2 phone:min-h-(--row) phone:gap-4 phone:active:bg-surface-2",
                      selected ? "bg-surface-3" : "hover:bg-surface",
                    )}
                  >
                    <Icon className="size-4 shrink-0 text-subtle-foreground phone:size-6" />
                    <span className="flex min-w-0 flex-1 items-center gap-4 phone:flex-col phone:items-stretch phone:gap-0.5">
                      <span className="min-w-0 flex-1 truncate font-semibold phone:text-base">
                        {device.name}
                      </span>
                      <span className="min-w-[45%] truncate text-muted-foreground phone:text-xs">
                        {lastSyncText(device)}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-subtle-foreground phone:size-5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {detail && (
        <DetailPanel
          title={detail.name}
          label={`${detail.name} details`}
          onClose={close}
          className="device-panel"
          footer={
            <Button variant="danger" onClick={() => setRevoking(detail)}>
              Revoke device
            </Button>
          }
        >
          {renaming ? (
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void saveRename();
              }}
            >
              <Field label="Device name" className="min-w-0 flex-1">
                <Input
                  value={name}
                  autoFocus
                  placeholder="e.g. Work laptop"
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" loading={renameDevice.isPending}>
                Save
              </Button>
            </form>
          ) : (
            <Button size="block" onClick={() => setRenaming(true)}>
              <Pencil />
              Rename
            </Button>
          )}
          <dl className="mt-4 border-t border-border pt-3">
            <DetailRow label="Last synced" value={detail.lastSync} />
            <DetailRow label="Paired" value={detail.added} />
            <DetailRow label="Device ID" value={detail.deviceId} mono />
          </dl>
          <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-sm">
            <h3 className="font-semibold">Fingerprint</h3>
            <IconButton label="Copy fingerprint" onClick={() => void copyFingerprint()}>
              <Copy />
            </IconButton>
          </div>
          <p className="text-xs text-muted-foreground">
            Envryn checks this key every time the two devices sync.
          </p>
          <p className="mt-2 select-text break-all rounded-md bg-chrome px-3 py-2.5 font-mono text-xs">
            {detail.fingerprint}
          </p>
        </DetailPanel>
      )}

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
          <div role="alert">
            <p className="font-semibold">Pairing didn't complete.</p>
            <p className="mt-1 text-muted-foreground">{pairing.error ?? "Something went wrong."}</p>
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
                <p role="status" className="text-sm text-muted-foreground">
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
                <p role="status" className="max-w-[42ch] text-center text-sm text-muted-foreground">
                  A new device wants to join. Trust it only if it shows this same code.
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
