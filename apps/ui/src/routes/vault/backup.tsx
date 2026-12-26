import * as React from "react";
import { FileDown, RotateCcw } from "lucide-react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { PageBody, PageHeader } from "@/components/envryn/PageHeader";
import { Button, Field, FormError, Input, Modal } from "@/components/envryn/ui";
import { PasswordStrengthMeter } from "@/components/envryn/PasswordStrengthMeter";
import { backupCreate, backupRestore, IpcError } from "@/lib/ipc";
import { expectFilePicker } from "@/lib/platform";
import { useRefreshVaultCache } from "@/lib/use-vault";

export const Route = createFileRoute("/vault/backup")({ component: Backup });

interface RestoreErrors {
  backup?: string;
  next?: string;
  form?: string;
}

function restoreErrorMessage(err: unknown): string {
  if (err instanceof IpcError) {
    return err.code === "auth_failed" ? "That backup password did not work." : err.message;
  }
  return "That backup could not be restored.";
}

function CreateBackupModal({
  open,
  onOpenChange,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
}>) {
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // On close as well as on open, so no password stays in memory.
    setPassword("");
    setConfirm("");
    setError(null);
    setLoading(false);
  }, [open]);

  async function create() {
    setError(null);
    if (password.length < 8) {
      setError("Your backup password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      // Rust opens the system Save dialog; `null` means it was cancelled,
      // which is not an error -- leave the modal open to try again.
      expectFilePicker();
      const savedTo = await backupCreate(password);
      if (savedTo === null) return;
      onOpenChange(false);
      toast("Backup saved", { description: savedTo });
    } catch (err) {
      setError(err instanceof IpcError ? err.message : "That backup could not be created.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      keepOpen
      onSubmit={() => void create()}
      title="Create encrypted backup"
      description="Choose a password for this backup. Envryn cannot recover it if you lose it. You pick where to save the file next."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={loading}>
            Choose location and save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Backup password" hint="At least 8 characters." error={error ?? undefined}>
          <Input
            type="password"
            autoFocus
            invalid={Boolean(error)}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
          />
          <PasswordStrengthMeter password={password} />
        </Field>
        <Field label="Confirm password">
          <Input
            type="password"
            value={confirm}
            onChange={(event) => {
              setConfirm(event.target.value);
              setError(null);
            }}
          />
        </Field>
      </div>
    </Modal>
  );
}

function RestoreBackupModal({
  open,
  onOpenChange,
  onRestored,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onRestored: (count: number) => void;
}>) {
  const [backupPassword, setBackupPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [errors, setErrors] = React.useState<RestoreErrors>({});
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // On close as well as on open, so no password stays in memory.
    setBackupPassword("");
    setNewPassword("");
    setConfirm("");
    setErrors({});
    setLoading(false);
  }, [open]);

  async function restore() {
    setErrors({});
    if (!backupPassword) {
      setErrors({ backup: "Enter the password this backup was created with." });
      return;
    }
    if (newPassword.length < 8) {
      setErrors({ next: "Your new master password must be at least 8 characters." });
      return;
    }
    if (newPassword !== confirm) {
      setErrors({ next: "Those new passwords do not match." });
      return;
    }
    setLoading(true);
    try {
      // Rust opens the system Open dialog; `null` means it was cancelled.
      expectFilePicker();
      const summary = await backupRestore(backupPassword, newPassword);
      if (summary === null) return;
      onOpenChange(false);
      onRestored(summary.restored);
    } catch (err) {
      const message = restoreErrorMessage(err);
      const wrongPassword = err instanceof IpcError && err.code === "auth_failed";
      setErrors(wrongPassword ? { backup: message } : { form: message });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      keepOpen
      onSubmit={() => void restore()}
      title="Restore from backup"
      description="This replaces the vault on this device. The current vault file is kept beside it under another name. You choose the backup file next."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={loading}>
            Choose backup file and restore
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError>{errors.form}</FormError>
        <Field label="Backup password" error={errors.backup}>
          <Input
            type="password"
            autoFocus
            invalid={Boolean(errors.backup)}
            value={backupPassword}
            onChange={(event) => {
              setBackupPassword(event.target.value);
              setErrors({});
            }}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label="New master password"
            hint="At least 8 characters, for opening the vault on this device."
            error={errors.next}
          >
            <Input
              type="password"
              invalid={Boolean(errors.next)}
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                setErrors({});
              }}
            />
            <PasswordStrengthMeter password={newPassword} />
          </Field>
          <Field label="Confirm new password">
            <Input
              type="password"
              value={confirm}
              onChange={(event) => {
                setConfirm(event.target.value);
                setErrors({});
              }}
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function Backup() {
  const navigate = useNavigate();
  const refreshVaultCache = useRefreshVaultCache();
  const [creating, setCreating] = React.useState(false);
  const [restoring, setRestoring] = React.useState(false);

  function handleRestored(count: number) {
    void refreshVaultCache();
    toast(`Restored ${count} secret${count === 1 ? "" : "s"}`, {
      description: "Your vault now uses the new password. Pair your other devices again to sync.",
    });
    void navigate({ to: "/vault" });
  }

  return (
    <>
      <PageHeader title="Backup" />
      <PageBody className="space-y-8">
        <section>
          <h2 className="text-base font-semibold">Make a backup</h2>
          <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">
            Saves an encrypted copy of everything in this vault to a file you choose. The file gets
            a password of its own. Envryn cannot recover that password, so keep it somewhere safe.
          </p>
          <Button variant="primary" className="mt-4 phone:w-full" onClick={() => setCreating(true)}>
            <FileDown />
            Back up now
          </Button>
        </section>
        <section className="border-t border-border pt-6">
          <h2 className="text-base font-semibold">Restore a backup</h2>
          <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">
            Replaces the vault on this device with the one in a backup file. You will need that
            backup's password, and your devices have to be paired again afterwards.
          </p>
          <Button className="mt-4 phone:w-full" onClick={() => setRestoring(true)}>
            <RotateCcw />
            Restore
          </Button>
        </section>
      </PageBody>

      <CreateBackupModal open={creating} onOpenChange={setCreating} />
      <RestoreBackupModal
        open={restoring}
        onOpenChange={setRestoring}
        onRestored={handleRestored}
      />
    </>
  );
}
