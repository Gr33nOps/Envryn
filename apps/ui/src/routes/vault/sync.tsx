import * as React from "react";
import { Check, CircleAlert, RefreshCw, TriangleAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import * as ipc from "@/lib/ipc";
import { syncResultMessage } from "@/lib/auto-sync";
import { lastSyncText } from "@/lib/envryn-data";
import { useConflicts, useDevices } from "@/lib/use-vault";
import { deviceIcon } from "@/lib/secret-icons";
import { buttonVariants } from "@/components/envryn/button-styles";
import { PageBody, PageHeader } from "@/components/envryn/PageHeader";
import { Button, ConfirmDialog, EmptyState, StatusLabel } from "@/components/envryn/ui";

export const Route = createFileRoute("/vault/sync")({ component: Sync });

type Outcome = "ok" | "failed";

/** Pause between looks at the network while this page is open. */
const BROWSE_PAUSE_MS = 4_000;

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

  const offline = "This device did not answer. Check that it is awake and Envryn is open on it.";

  return (
    <>
      <PageHeader
        title="Sync"
        action={
          devices.length > 0
            ? {
                label: "Sync now",
                icon: RefreshCw,
                onClick: () => void syncNow(),
                loading: syncing,
              }
            : undefined
        }
      />

      {devicesQuery.isFetched && devices.length === 0 && conflicts.length === 0 ? (
        <EmptyState
          title="Nothing to sync with yet"
          body="Pair a second device, and Envryn keeps the two the same over your own network."
          action={
            <Link to="/vault/devices" className={buttonVariants({ variant: "primary" })}>
              Go to devices
            </Link>
          }
        />
      ) : (
        <PageBody>
          {conflicts.length > 0 && (
            <section className="mb-8">
              <h2 className="text-base font-semibold">
                {conflicts.length} {conflicts.length === 1 ? "edit" : "edits"} to review
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Two devices changed the same secret before they synced. The newer change is in use.
                Decide what happens to the older one.
              </p>
              <ul className="mt-2">
                {conflicts.map((c) => (
                  <li
                    key={c.conflict_id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3"
                  >
                    <span className="flex min-w-[160px] flex-1 items-center gap-3 text-sm font-semibold">
                      <TriangleAlert className="size-4 shrink-0 text-warning phone:size-5" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{c.record.name}</span>
                    </span>
                    <span className="flex gap-2 phone:w-full phone:[&>*]:flex-1">
                      <Button
                        variant="danger"
                        loading={resolving?.id === c.conflict_id && resolving.action === "discard"}
                        disabled={resolving !== null}
                        onClick={() => setDiscarding(c)}
                      >
                        Discard
                      </Button>
                      <Button
                        loading={resolving?.id === c.conflict_id && resolving.action === "keep"}
                        disabled={resolving !== null}
                        onClick={() => void recover(c.conflict_id)}
                      >
                        Keep both
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {devices.length > 0 && (
            <section>
              <p role="status" className="min-h-6 text-sm text-muted-foreground">
                {results.includes("ok") && !anyFailed && !syncing && conflicts.length === 0 ? (
                  <span className="flex items-center gap-2 text-success">
                    <Check className="size-4" />
                    Everything is up to date.
                  </span>
                ) : (
                  "Devices sync when both are on the same network with Envryn open and unlocked."
                )}
              </p>
              <ul className="mt-1">
                {devices.map((device) => {
                  const Icon = deviceIcon(device.name);
                  const online = Boolean(peerFor(device.deviceId));
                  const outcome = outcomes[device.id];
                  return (
                    <li
                      key={device.id}
                      className="flex min-h-14 items-center gap-3 border-b border-border py-2.5 phone:min-h-(--row) phone:gap-4"
                    >
                      <Icon className="size-4 shrink-0 text-subtle-foreground phone:size-6" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold phone:text-base">
                          {device.name}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {outcome === "failed" && !syncing
                            ? offline
                            : outcome === "ok"
                              ? "Synced just now"
                              : lastSyncText(device)}
                        </span>
                      </span>
                      <DeviceStatusLabel outcome={outcome} syncing={syncing} online={online} />
                    </li>
                  );
                })}
              </ul>
              {anyFailed && !syncing && (
                <div role="alert" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <p className="flex items-center gap-2 text-sm text-destructive">
                    <CircleAlert className="size-4 shrink-0" />
                    Sync could not complete for one or more devices.
                  </p>
                  <Button onClick={() => void syncNow()}>Retry</Button>
                </div>
              )}
            </section>
          )}
        </PageBody>
      )}

      <ConfirmDialog
        open={discarding !== null}
        onOpenChange={(open) => !open && setDiscarding(null)}
        title={`Discard the older edit of ${discarding?.record.name ?? "this secret"}?`}
        body="The value in that edit will be gone for good. The newer edit stays as it is."
        confirmLabel="Discard edit"
        onConfirm={() => discarding && void discard(discarding.conflict_id)}
      />
    </>
  );
}
