import * as React from "react";
import { AlertTriangle, Copy, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { environmentLabel, isCodeName, type Secret } from "@/lib/envryn-data";
import { DetailPanel } from "./DetailPanel";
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

const valueBox =
  "max-h-[240px] select-text overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-chrome px-3 py-2.5 font-mono text-sm";

function RevealedField({ field }: Readonly<{ field: PayloadField }>) {
  return (
    <div>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="truncate text-sm text-muted-foreground">{field.label}</span>
        <IconButton label={`Copy ${field.label}`} onClick={() => void copyValue(field.value)}>
          <Copy />
        </IconButton>
      </div>
      <div className={valueBox}>{field.value}</div>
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
        : undefined;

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

  // An environment variable is usually saved under its own name, which is
  // already at the top.
  const shown = fields?.filter(
    (field) => field.label !== "Variable name" || field.value !== secret.name,
  );

  return (
    <DetailPanel
      title={secret.name}
      label={`${secret.name} details`}
      mono={isCodeName(secret)}
      onClose={() => select(null)}
      className="secret-panel"
      footer={
        <>
          <Button onClick={() => openEdit(secret)}>
            <Pencil />
            Edit
          </Button>
          <Button variant="danger" aria-label="Delete secret" onClick={() => setDeleting(true)}>
            <Trash2 />
            Delete
          </Button>
        </>
      }
    >
      {secret.damaged ? (
        <div className="text-sm">
          <p className="flex items-center gap-2 font-semibold text-warning">
            <AlertTriangle className="size-4 shrink-0" />
            This secret couldn't be opened.
          </p>
          <p className="mt-1 text-muted-foreground">
            The stored data may be damaged. Restore from a backup or replace this secret.
          </p>
        </div>
      ) : (
        <>
          {!shown ? (
            <div className={`${valueBox} truncate`}>
              <span aria-hidden="true">{"•".repeat(20)}</span>
              <span className="sr-only">Hidden</span>
            </div>
          ) : shown.length === 1 && shown[0] ? (
            <div className={valueBox}>{shown[0].value}</div>
          ) : (
            <div className="space-y-2">
              {shown.map((field, index) => (
                <RevealedField key={index} field={field} />
              ))}
            </div>
          )}
          <div className="mt-3 flex gap-2 [&>*]:flex-1">
            <Button variant="primary" onClick={() => void copySecret(secret.id)}>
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
                {!revealing && <Eye />}
                Reveal
              </Button>
            )}
          </div>
          <p className="mt-2 min-h-[1.4em] text-xs text-muted-foreground">
            {revealed
              ? `Hides in ${left} seconds`
              : secret.hasNotes
                ? "This secret has notes. Reveal shows them too."
                : ""}
          </p>
        </>
      )}

      <dl className="mt-3 border-t border-border pt-3">
        <DetailRow label="Type" value={secret.type} />
        {secret.provider && <DetailRow label="Provider" value={secret.provider} />}
        {secret.project && <DetailRow label="Project" value={secret.project} />}
        <DetailRow label="Environment" value={environmentLabel(secret.environment)} />
        {secret.tags?.length ? <DetailRow label="Tags" value={secret.tags.join(", ")} /> : null}
        {expiry && (
          <DetailRow
            label="Expires"
            value={
              <span className={expiryToneClass}>
                {expiry.date}
                {expiry.tone !== "ok" && ` (${expiry.label.toLowerCase()})`}
              </span>
            }
          />
        )}
        <DetailRow label="Created" value={secret.created} />
        <DetailRow label="Updated" value={secret.updated} />
      </dl>

      <DeleteSecretDialog
        secret={deleting ? secret : null}
        onClose={() => setDeleting(false)}
        onConfirm={() => void remove()}
      />
    </DetailPanel>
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
