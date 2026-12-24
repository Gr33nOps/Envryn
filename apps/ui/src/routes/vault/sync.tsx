import * as React from "react";
import { Check, CircleAlert, RefreshCw, TriangleAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import * as ipc from "@/lib/ipc";
import { syncResultMessage } from "@/lib/auto-sync";
import { useConflicts, useDevices } from "@/lib/use-vault";
import { Button, ConfirmDialog, DetailRow, Panel, StatusLabel } from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/sync")({ component: Sync });

type Outcome = "ok" | "failed";

/** Pause between looks at the network while this page is open. */
const BROWSE_PAUSE_MS = 4_000;

function deviceStatusText(outcome: Outcome | undefined, online: boolean, lastSync: string): string {
  if (outcome === "ok") return "Synced just now";
  if (outcome === "failed") return "Could not reach this device";
  if (online) return "Seen on this network";
  return `Last sync ${lastSync}`;
}

function DeviceStatusLabel({
  outcome,
  syncing,
  online,
}: Readonly<{ outcome: Outcome | undefined; syncing: boolean; online: boolean }>) {
  if (syncing) return <StatusLabel tone="syncing">Syncing</StatusLabel>;
  if (outcome === "failed") return <StatusLabel tone="danger">Failed</StatusLabel>;
  if (online) return <StatusLabel tone="success">Online</StatusLabel>;
  return <StatusLabel tone="neutral">Offline</StatusLabel>;
}

function Sync() {
  const devicesQuery = useDevices();
  const devices = devicesQuery.data ?? [];
  const [syncing, setSyncing] = React.useState(false);
  const [peers, setPeers] = React.useState<ipc.DiscoveredPeer[]>([]);
  const [outcomes, setOutcomes] = React.useState<Record<string, Outcome>>({});
  const [lastSyncAt, setLastSyncAt] = React.useState<Date | null>(null);
  const client = useQueryClient();
  const conflicts = useConflicts().data ?? [];
  const [resolving, setResolving] = React.useState<{
    id: string;
    action: "keep" | "discard";
  } | null>(null);
  const [discarding, setDiscarding] = React.useState<ipc.ConflictSummary | null>(null);

  async function recover(conflictId: string) {
    setResolving({ id: conflictId, action: "keep" });
    try {
      await ipc.conflictRecover(conflictId);
      toast("Kept as a new, separate secret.");
      await client.invalidateQueries();
    } catch (err) {
      toast(err instanceof ipc.IpcError ? err.message : "Could not recover this conflict.");
    } finally {
      setResolving(null);
    }
  }

  async function discard(conflictId: string) {
    setResolving({ id: conflictId, action: "discard" });
    try {
      await ipc.conflictDiscard(conflictId);
      toast("Discarded.");
      await client.invalidateQueries({ queryKey: ["conflicts"] });
    } catch (err) {
      toast(err instanceof ipc.IpcError ? err.message : "Could not discard this conflict.");
    } finally {
      setResolving(null);
    }
  }

  const refreshPeers = React.useCallback(async (): Promise<ipc.DiscoveredPeer[]> => {
    if (!ipc.isTauri()) return [];
    try {
      const found = await ipc.discoveryBrowse();
      setPeers(found);
      return found;
    } catch {
      setPeers([]);
      return [];
    }
  }, []);

  // Keep "Online" and "Offline" live while this page is open. Each look waits
  // for the one before it, and none run while the window is hidden.
  React.useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const look = async () => {
      if (!document.hidden) await refreshPeers();
      if (!stopped) timer = window.setTimeout(() => void look(), BROWSE_PAUSE_MS);
    };
    void look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [refreshPeers]);

  function peerFor(deviceId: string) {
    return peers.find((p) => p.device_id === deviceId);
  }

  async function syncNow() {
    setSyncing(true);
    try {
      const found = await refreshPeers();
      const results: Record<string, Outcome> = {};
      let totalReceived = 0;
      let totalSent = 0;
      let totalConflicts = 0;
      let totalSkipped = 0;
      let attempted = 0;

      for (const device of devices) {
        const peer = found.find((p) => p.device_id === device.deviceId);
        if (!peer || peer.addresses.length === 0) continue;
        attempted += 1;
        try {
          const summary = await ipc.syncPeer(peer.addresses, peer.port);
          results[device.id] = "ok";
          totalReceived += summary.records_applied;
          totalSent += summary.records_sent;
          totalConflicts += summary.conflicts;
          totalSkipped += summary.records_skipped;
        } catch {
          results[device.id] = "failed";
        }
      }

      setOutcomes(results);
      const succeeded = Object.values(results).filter((result) => result === "ok").length;
      if (succeeded > 0) {
        setLastSyncAt(new Date());
        await client.invalidateQueries();
      }
      if (attempted === 0) {
        toast("No trusted devices found on this network");
      } else if (succeeded === 0) {
        toast("Sync could not complete");
      } else if (totalConflicts > 0) {
        toast(
          `Sync complete. ${totalConflicts} conflicting edit${totalConflicts === 1 ? "" : "s"} found. Review below.`,
        );
      } else {
        toast(syncResultMessage(totalSent, totalReceived));
      }
      if (totalSkipped > 0) {
        toast(`${totalSkipped} secret${totalSkipped === 1 ? "" : "s"} skipped`, {
          description:
            "They come from a newer version of Envryn. Update this device, then sync again.",
        });
      }
    } catch (err) {
      toast(err instanceof ipc.IpcError ? err.message : "Sync could not complete.");
    } finally {
      setSyncing(false);
    }
  }

  const results = Object.values(outcomes);
  const anyFailed = results.includes("failed");
  const onlineCount = devices.filter((device) => peerFor(device.deviceId)).length;

  return (
    <div className="min-h-full bg-background">
      <div className="content-wrap content-wrap--narrow">
        <header className="page-hero">
          <div>
            <p className="breadcrumb">
              Vault <span>/</span> Sync
            </p>
            <h1 className="mt-3 text-[22px] font-semibold tracking-[-0.035em]">Sync</h1>
            <p className="mt-1.5 max-w-[54ch] text-[12.5px] text-muted-foreground">
              Keep approved devices up to date over your local network.
            </p>
          </div>
          <Button variant="primary" size="lg" loading={syncing} onClick={() => void syncNow()}>
            <RefreshCw />
            Sync now
          </Button>
        </header>

        <Panel className="mb-4 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <DetailRow label="What is synced" value="Secrets and projects, encrypted" />
            <DetailRow
              label="Last sync this session"
              value={lastSyncAt ? lastSyncAt.toLocaleTimeString() : "Not yet"}
            />
          </div>
        </Panel>

        <div className="mb-3 flex items-center justify-between">
          <span className="text-[12.5px] font-medium">Trusted devices</span>
          <span className="text-[11px] text-subtle-foreground">
            {devices.length} device{devices.length === 1 ? "" : "s"} · {onlineCount} on this network
          </span>
        </div>

        <Panel>
          {devices.length ? (
            devices.map((device) => {
              const online = Boolean(peerFor(device.deviceId));
              const outcome = outcomes[device.id];
              return (
                <div
                  key={device.id}
                  className="flex items-center gap-3 border-b border-border/60 px-4 py-3.5 last:border-0"
                >
                  <span className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface-2 text-muted-foreground">
                    <RefreshCw className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] font-medium">{device.name}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {deviceStatusText(outcome, online, device.lastSync)}
                    </p>
                  </div>
                  <DeviceStatusLabel outcome={outcome} syncing={syncing} online={online} />
                </div>
              );
            })
          ) : (
            <div className="px-4 py-8 text-center text-[12px] text-subtle-foreground">
              No trusted devices yet.{" "}
              <Link to="/vault/devices" className="text-primary underline underline-offset-2">
                Pair a device
              </Link>{" "}
              to start syncing.
            </div>
          )}
        </Panel>

        {conflicts.length > 0 && (
          <>
            <div className="mb-3 mt-6 flex items-center justify-between">
              <span className="text-[12.5px] font-medium">Conflicts</span>
              <span className="text-[11px] text-subtle-foreground">
                {conflicts.length} pending review
              </span>
            </div>
            <p className="mb-3 text-[11.5px] leading-relaxed text-muted-foreground">
              Two devices edited the same secret before they synced. The most recent edit is what
              you see everywhere else; the other edit is kept here until you decide.
            </p>
            <Panel>
              {conflicts.map((c) => (
                <div
                  key={c.conflict_id}
                  className="flex flex-wrap items-center gap-3 border-b border-border/60 px-4 py-3.5 last:border-0"
                >
                  <span className="inline-flex size-8 items-center justify-center rounded-md border border-warning/40 bg-warning/10 text-warning">
                    <TriangleAlert className="size-3.5" />
                  </span>
                  <div className="min-w-[180px] flex-1">
                    <p className="text-[12.5px] font-medium">{c.record.name}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      An older edit to this secret, replaced by a newer one from another device.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    loading={resolving?.id === c.conflict_id && resolving.action === "discard"}
                    disabled={resolving !== null}
                    onClick={() => setDiscarding(c)}
                  >
                    Discard
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={resolving?.id === c.conflict_id && resolving.action === "keep"}
                    disabled={resolving !== null}
                    onClick={() => void recover(c.conflict_id)}
                  >
                    Keep as new secret
                  </Button>
                </div>
              ))}
            </Panel>
          </>
        )}

        {results.includes("ok") && !anyFailed && !syncing && (
          <p role="status" className="mt-3 flex items-center gap-1.5 text-[12px] text-success">
            <Check className="size-3.5" />
            Everything is up to date.
          </p>
        )}
        {anyFailed && !syncing && (
          <div
            role="alert"
            className="mt-3 rounded-md border border-destructive/35 bg-destructive-muted px-3 py-3"
          >
            <p className="flex items-center gap-1.5 text-[12.5px] text-destructive">
              <CircleAlert className="size-3.5" />
              Sync could not complete for one or more devices.
            </p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              The device did not respond on the local network. Check that it is awake and connected,
              then try again.
            </p>
            <Button className="mt-2" size="sm" onClick={() => void syncNow()}>
              Retry
            </Button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={discarding !== null}
        onOpenChange={(open) => !open && setDiscarding(null)}
        title={`Discard the older edit of ${discarding?.record.name ?? "this secret"}?`}
        body="The value in that edit will be gone for good. The newer edit stays as it is."
        confirmLabel="Discard edit"
        onConfirm={() => discarding && void discard(discarding.conflict_id)}
      />
    </div>
  );
}
