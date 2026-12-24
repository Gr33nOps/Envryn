import * as React from "react";
import { X, Copy, Eye, EyeOff, Pencil, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { environmentLabel, type Secret } from "@/lib/envryn-data";
import { Button, ConfirmDialog, DetailRow, IconButton } from "./ui";
import {
  expiryInfo,
  payloadFields,
  tauriVaultRepository,
  type PayloadField,
} from "@/lib/vault-repository";
import { copySecret, copyValue } from "@/lib/vault-actions";
import { IpcError } from "@/lib/ipc";
import { useDeleteSecret } from "@/lib/use-vault";
import { useVaultUI } from "./vault-context";

const REVEAL_SECONDS = 20;

function RevealedField({ field }: Readonly<{ field: PayloadField }>) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11.5px] text-muted-foreground">{field.label}</span>
        <IconButton label={`Copy ${field.label}`} onClick={() => void copyValue(field.value)}>
          <Copy />
        </IconButton>
      </div>
      <div className="max-h-[220px] min-h-[30px] overflow-y-auto whitespace-pre-wrap break-all rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-relaxed">
        {field.value}
      </div>
    </div>
  );
}

/**
 * The details of one secret.
 *
 * Render it with the secret's ID as `key`. A new secret then gets a new panel,
 * so a value still being fetched for the last one has nowhere to appear.
 */
export function SecretPanel({ secret }: Readonly<{ secret: Secret }>) {
  const { select, openEdit } = useVaultUI();
  const deleteSecret = useDeleteSecret();

  /**
   * The plaintext, held only while it is on screen.
   *
   * Fetched on demand rather than arriving with the list, because a list
   * carries no secret material by design.
   */
  const [fields, setFields] = React.useState<PayloadField[] | null>(null);
  const [revealing, setRevealing] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [left, setLeft] = React.useState(REVEAL_SECONDS);

  const revealed = fields !== null;
  const expiry = expiryInfo(secret.expiresMs);
  const expiryToneClass =
    expiry?.tone === "expired"
      ? "text-destructive"
      : expiry?.tone === "soon"
        ? "text-warning"
        : "text-muted-foreground";

  // An edit, here or on another device, makes what is on screen out of date.
  React.useEffect(() => setFields(null), [secret.updatedMs]);

  React.useEffect(() => {
    if (!revealed) return;
    const hideAt = Date.now() + REVEAL_SECONDS * 1000;
    setLeft(REVEAL_SECONDS);
    const timer = setInterval(() => {
      const seconds = Math.ceil((hideAt - Date.now()) / 1000);
      if (seconds <= 0) setFields(null);
      else setLeft(seconds);
    }, 1000);
    return () => clearInterval(timer);
  }, [revealed]);

  async function reveal() {
    setRevealing(true);
    try {
      const record = await tauriVaultRepository.revealSecretRecord(secret.id);
      const shown = payloadFields(record.payload);
      if (record.notes) shown.push({ label: "Notes", value: record.notes });
      setFields(shown);
    } catch (err) {
      toast(err instanceof IpcError ? err.message : "That secret could not be opened.");
    } finally {
      setRevealing(false);
    }
  }

  async function remove() {
    try {
      await deleteSecret.mutateAsync(secret.id);
      select(null);
      toast("Secret deleted");
    } catch (err) {
      toast(err instanceof IpcError ? err.message : "That secret could not be deleted.");
    }
  }

  return (
    <aside
      aria-label={`${secret.name} details`}
      className="secret-panel flex w-[320px] shrink-0 flex-col border-l border-border bg-surface xl:w-[344px]"
    >
      <div className="flex h-9 items-center justify-between gap-2 border-b border-border px-3">
        <span className="truncate font-mono text-[12.5px] font-medium">{secret.name}</span>
        <IconButton label="Close (Esc)" onClick={() => select(null)}>
          <X />
        </IconButton>
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3.5">
        <DetailRow label="Type" value={secret.type} />
        <div className="grid grid-cols-2 gap-3">
          <DetailRow label="Project" value={secret.project} />
          <DetailRow label="Environment" value={environmentLabel(secret.environment)} />
        </div>
        {secret.provider && <DetailRow label="Provider" value={secret.provider} />}

        <div>
          <div className="flex items-center justify-between gap-3">
            <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-subtle-foreground">
              Value
            </div>
            {!secret.damaged && !revealed && (
              <span className="text-[11px] text-subtle-foreground">
                {secret.hasNotes ? "Value and notes are hidden" : "Hidden until revealed"}
              </span>
            )}
          </div>
          {secret.damaged ? (
            <div className="mt-1 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-2">
              <p className="flex items-center gap-1.5 text-[12px] text-warning">
                <AlertTriangle className="size-3.5" />
                This secret couldn't be opened.
              </p>
              <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                The stored data may be damaged. Restore from a backup or replace this secret.
              </p>
            </div>
          ) : (
            <>
              {fields ? (
                <div className="mt-1 space-y-2.5">
                  {fields.map((field, index) => (
                    <RevealedField key={index} field={field} />
                  ))}
                </div>
              ) : (
                <div className="mt-1 min-h-[30px] break-all rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-relaxed">
                  <span aria-hidden="true">••••••••••••••••••••••••••••</span>
                </div>
              )}
              <div className="mt-2 flex items-center gap-2">
                <Button onClick={() => void copySecret(secret.id)}>
                  <Copy />
                  Copy
                </Button>
                {revealed ? (
                  <Button onClick={() => setFields(null)}>
                    <EyeOff />
                    Hide
                  </Button>
                ) : (
                  <Button loading={revealing} onClick={() => void reveal()}>
                    <Eye />
                    Reveal
                  </Button>
                )}
                {revealed && (
                  <span className="ml-auto text-[11px] text-subtle-foreground">
                    Hides in {left}s
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        {secret.tags?.length ? (
          <DetailRow
            label="Tags"
            value={
              <span className="flex flex-wrap gap-1">
                {secret.tags.map((t) => (
                  <span
                    key={t}
                    className="rounded border border-border bg-surface-2 px-1.5 py-px text-[11px] text-muted-foreground"
                  >
                    {t}
                  </span>
                ))}
              </span>
            }
          />
        ) : null}

        {expiry && (
          <DetailRow
            label="Expires"
            value={
              <span className={`inline-flex items-center gap-1.5 ${expiryToneClass}`}>
                {expiry.tone !== "ok" && <AlertTriangle className="size-3.5" />}
                {expiry.tone === "ok" ? expiry.date : `${expiry.label} · ${expiry.date}`}
              </span>
            }
          />
        )}

        <div className="grid grid-cols-2 gap-3 border-t border-border pt-3.5">
          <DetailRow label="Created" value={secret.created} />
          <DetailRow label="Last updated" value={secret.updated} />
        </div>

        <div className="pt-1">
          <Button size="block" onClick={() => openEdit(secret)}>
            <Pencil />
            Edit
          </Button>
        </div>
      </div>

      <div className="border-t border-border px-3.5 py-2.5">
        <Button variant="danger" size="block" onClick={() => setDeleting(true)}>
          Delete secret
        </Button>
      </div>

      <DeleteSecretDialog
        secret={deleting ? secret : null}
        onClose={() => setDeleting(false)}
        onConfirm={() => void remove()}
      />
    </aside>
  );
}

export function DeleteSecretDialog({
  secret,
  onClose,
  onConfirm,
}: Readonly<{ secret: Secret | null; onClose: () => void; onConfirm: () => void }>) {
  return (
    <ConfirmDialog
      open={secret !== null}
      onOpenChange={(open) => !open && onClose()}
      title={`Delete ${secret?.name ?? "secret"}?`}
      body="This secret will be permanently removed from this vault, and from paired devices when they next sync. This can't be undone."
      confirmLabel="Delete secret"
      onConfirm={onConfirm}
    />
  );
}
