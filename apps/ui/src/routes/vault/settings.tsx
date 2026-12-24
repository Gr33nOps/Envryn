import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, KeyRound, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Field,
  Input,
  Modal,
  Panel,
  SectionLabel,
  Select,
  SettingsRow,
  Switch,
} from "@/components/envryn/ui";
import { buttonVariants } from "@/components/envryn/button-styles";
import { PasswordStrengthMeter } from "@/components/envryn/PasswordStrengthMeter";
import { isAndroidClient } from "@/lib/platform";
import { useSettings, useUpdateSettings, useVaultStatus } from "@/lib/use-vault";
import {
  IpcError,
  updatesOpen,
  vaultChangePassword,
  vaultDisablePlatformProtection,
  vaultEnablePlatformProtection,
  type AppSettings,
} from "@/lib/ipc";

export const Route = createFileRoute("/vault/settings")({ component: Settings });

function Group({
  label,
  description,
  children,
}: Readonly<{
  label: string;
  description?: string;
  children: React.ReactNode;
}>) {
  return (
    <section className="space-y-1.5">
      <div>
        <SectionLabel>{label}</SectionLabel>
        {description && <p className="mt-1 text-[11px] text-subtle-foreground">{description}</p>}
      </div>
      <Panel>{children}</Panel>
    </section>
  );
}

/** Ask for the current master password before enabling platform protection --
 * see docs/CRYPTOGRAPHY.md: enabling an alternate unlock path deserves the
 * same friction as changing the primary one. */
function EnablePlatformProtectionModal({
  open,
  onOpenChange,
  onEnabled,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onEnabled: () => void;
}>) {
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // On close as well as on open, so no password stays in memory.
    setPassword("");
    setError(null);
    setLoading(false);
  }, [open]);

  async function confirm() {
    setError(null);
    setLoading(true);
    try {
      await vaultEnablePlatformProtection(password);
      onOpenChange(false);
      onEnabled();
      toast("This Windows account can now unlock the vault");
    } catch (err) {
      setError(
        err instanceof IpcError && err.code === "auth_failed"
          ? "That password did not work."
          : "That could not be enabled.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      onSubmit={() => void confirm()}
      title="Confirm your master password"
      description="This lets Envryn unlock without your master password, tied to this Windows user account on this PC. Your master password still works too."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={loading}>
            Enable
          </Button>
        </>
      }
    >
      <Field label="Master password" error={error ?? undefined}>
        <Input
          type="password"
          autoFocus
          value={password}
          invalid={Boolean(error)}
          onChange={(event) => {
            setPassword(event.target.value);
            setError(null);
          }}
        />
      </Field>
    </Modal>
  );
}

function ChangePasswordModal({
  open,
  onOpenChange,
}: Readonly<{
  open: boolean;
  onOpenChange: (v: boolean) => void;
}>) {
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [confirmValue, setConfirmValue] = React.useState("");
  const [errors, setErrors] = React.useState<{
    current?: string;
    next?: string;
    confirm?: string;
  }>({});
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // On close as well as on open, so no password stays in memory.
    setCurrent("");
    setNext("");
    setConfirmValue("");
    setErrors({});
    setLoading(false);
  }, [open]);

  async function confirm() {
    setErrors({});
    if (next.length < 8) {
      setErrors({ next: "Your new password must be at least 8 characters." });
      return;
    }
    if (next !== confirmValue) {
      setErrors({ confirm: "Those passwords do not match." });
      return;
    }
    setLoading(true);
    try {
      await vaultChangePassword(current, next);
      onOpenChange(false);
      toast("Master password changed");
    } catch (err) {
      setErrors(
        err instanceof IpcError && err.code === "auth_failed"
          ? { current: "Your current password did not match." }
          : { confirm: err instanceof IpcError ? err.message : "That could not be changed." },
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      keepOpen
      onSubmit={() => void confirm()}
      title="Change master password"
      description="Backups you already made keep their own passwords."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={loading}>
            Change password
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Current password" error={errors.current}>
          <Input
            type="password"
            invalid={Boolean(errors.current)}
            autoFocus
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <Field label="New password" hint="At least 8 characters." error={errors.next}>
          <Input
            type="password"
            invalid={Boolean(errors.next)}
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
          <PasswordStrengthMeter password={next} />
        </Field>
        <Field label="Confirm new password" error={errors.confirm}>
          <Input
            type="password"
            invalid={Boolean(errors.confirm)}
            value={confirmValue}
            onChange={(event) => setConfirmValue(event.target.value)}
          />
        </Field>
      </div>
    </Modal>
  );
}

const AUTO_LOCK_OPTIONS = [1, 5, 15, 30, 60];
const CLIPBOARD_OPTIONS = [10, 30, 60, 120];

/** The offered choices, plus the current one if it is not among them. */
function withCurrent(options: number[], current: number | undefined): number[] {
  if (current === undefined || options.includes(current)) return options;
  return [...options, current].sort((a, b) => a - b);
}

function Settings() {
  const client = useQueryClient();
  const { data: settings, isError } = useSettings();
  const saveSettings = useUpdateSettings();
  const { data: status } = useVaultStatus();
  const platformAvailable = status?.platform_protection_available ?? false;
  const platformEnabled = status?.platform_protection_enabled ?? false;
  const android = isAndroidClient();
  const [enabling, setEnabling] = React.useState(false);
  const [changingPassword, setChangingPassword] = React.useState(false);

  function updateSettings(patch: Partial<AppSettings>) {
    if (!settings) return;
    saveSettings.mutate(
      { ...settings, ...patch },
      { onError: () => toast("That setting could not be saved, so it was put back") },
    );
  }

  const refreshStatus = () => client.invalidateQueries({ queryKey: ["vault-status"] });

  async function togglePlatformProtection(enable: boolean) {
    if (enable) {
      setEnabling(true);
      return;
    }
    try {
      await vaultDisablePlatformProtection();
      await refreshStatus();
      toast("This Windows account can no longer unlock the vault on its own");
    } catch {
      toast("That could not be disabled");
    }
  }

  async function checkForUpdates() {
    try {
      await updatesOpen();
    } catch {
      toast("The website could not be opened. Visit gr33nops.github.io/Envryn");
    }
  }

  return (
    <div className="min-h-full bg-background">
      <div className="content-wrap content-wrap--narrow">
        <header className="page-hero">
          <div>
            <p className="breadcrumb">
              Vault <span>/</span> Settings
            </p>
            <h1 className="mt-3 text-[22px] font-semibold tracking-[-0.035em]">Settings</h1>
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">
              Choose how Envryn locks, syncs, and protects your vault.
            </p>
          </div>
        </header>

        {isError && (
          <p role="alert" className="mb-4 text-[12px] text-destructive">
            Your settings could not be loaded, so they cannot be changed right now.
          </p>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="space-y-5">
            <Group
              label="Security"
              description="These controls affect when someone can see your secret values."
            >
              <SettingsRow
                label="Auto-lock the vault"
                description={
                  android
                    ? "Lock after this long without touching Envryn. Leaving the app always locks it."
                    : "Lock after this long with no keyboard or mouse activity anywhere on this PC."
                }
                control={
                  <Select
                    aria-label="Auto-lock the vault"
                    disabled={!settings}
                    value={String(settings?.auto_lock_minutes ?? 5)}
                    onChange={(event) =>
                      updateSettings({ auto_lock_minutes: Number(event.target.value) })
                    }
                    className="w-[130px]"
                  >
                    {withCurrent(AUTO_LOCK_OPTIONS, settings?.auto_lock_minutes).map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {minutes} minute{minutes === 1 ? "" : "s"}
                      </option>
                    ))}
                  </Select>
                }
              />
              <SettingsRow
                label="Clear clipboard after copying"
                description="Remove secret values from the clipboard after this long."
                control={
                  <Select
                    aria-label="Clear clipboard after copying"
                    disabled={!settings}
                    value={String(settings?.clipboard_clear_seconds ?? 30)}
                    onChange={(event) =>
                      updateSettings({ clipboard_clear_seconds: Number(event.target.value) })
                    }
                    className="w-[130px]"
                  >
                    {withCurrent(CLIPBOARD_OPTIONS, settings?.clipboard_clear_seconds).map(
                      (seconds) => (
                        <option key={seconds} value={seconds}>
                          {seconds} seconds
                        </option>
                      ),
                    )}
                  </Select>
                }
              />
              {platformAvailable && (
                <SettingsRow
                  label="Unlock with this Windows account"
                  description="Skip the master password on this PC. Protected by Windows, tied to this user account. Your master password always keeps working."
                  control={
                    <div className="flex items-center gap-2">
                      <span className="text-[11.5px] text-muted-foreground">
                        {platformEnabled ? "On" : "Off"}
                      </span>
                      <Switch
                        label="Unlock with this Windows account"
                        checked={platformEnabled}
                        onCheckedChange={(checked) => void togglePlatformProtection(checked)}
                      />
                    </div>
                  }
                />
              )}
              <SettingsRow
                label="Master password"
                description="Change the password that opens the vault on this device. Paired devices keep their own."
                control={
                  <Button size="sm" onClick={() => setChangingPassword(true)}>
                    <KeyRound />
                    Change
                  </Button>
                }
              />
            </Group>

            <Group
              label="Devices and sync"
              description="Devices you pair sync directly over your local network, with no account and no cloud."
            >
              <SettingsRow
                label="Sync automatically"
                description="While Envryn is open and unlocked, keep paired devices on this network in sync in the background."
                control={
                  <Switch
                    label="Sync automatically"
                    checked={settings?.auto_sync ?? true}
                    onCheckedChange={(checked) => updateSettings({ auto_sync: checked })}
                  />
                }
              />
              <SettingsRow
                label="Trusted devices"
                description="Pair a new device, or rename and revoke existing ones."
                control={
                  <Link to="/vault/devices" className={buttonVariants({ size: "sm" })}>
                    Manage devices <ArrowRight />
                  </Link>
                }
              />
              <SettingsRow
                label="Sync details"
                description="See connected devices, activity, and conflicts."
                control={
                  <Link to="/vault/sync" className={buttonVariants({ size: "sm" })}>
                    View sync details <ArrowRight />
                  </Link>
                }
              />
            </Group>

            <Group
              label="Backup"
              description="Keep a protected copy in case this device is lost or breaks."
            >
              <SettingsRow
                label="Encrypted backup"
                description="Create or restore an encrypted backup file."
                control={
                  <Link to="/vault/backup" className={buttonVariants({ size: "sm" })}>
                    View backup details <ArrowRight />
                  </Link>
                }
              />
            </Group>

            {!android && (
              <Group
                label="Keyboard shortcuts"
                description="Shortcuts for the most common actions."
              >
                <SettingsRow
                  label="Search the vault"
                  control={<span className="kbd">Ctrl K</span>}
                />
                <SettingsRow label="Add a secret" control={<span className="kbd">Ctrl N</span>} />
                <SettingsRow
                  label="Copy the open secret"
                  control={<span className="kbd">Ctrl C</span>}
                />
                <SettingsRow label="Lock the vault" control={<span className="kbd">Ctrl L</span>} />
              </Group>
            )}

            <Group label="About">
              <SettingsRow
                label="Envryn"
                control={
                  <span className="text-[12px] text-muted-foreground">
                    Version {__ENVRYN_VERSION__}
                  </span>
                }
              />
              <SettingsRow
                label="Updates"
                description="Opens the Envryn website in your browser to compare versions. Envryn itself stays offline."
                control={
                  <Button size="sm" onClick={() => void checkForUpdates()}>
                    Check for updates
                  </Button>
                }
              />
            </Group>
          </div>
          <aside className="hidden lg:block">
            <div className="sticky top-5 rounded-lg border border-border bg-surface p-4">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
                <div>
                  <p className="text-[12px] font-medium">A note about sync</p>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    Every device you pair holds a full copy of your secrets, protected by its own
                    master password. Remove the ones you no longer use.
                  </p>
                  <Link
                    to="/vault/devices"
                    className="mt-3 inline-flex items-center gap-1 text-[11.5px] text-primary hover:text-foreground"
                  >
                    Review devices <ArrowRight className="size-3.5" />
                  </Link>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>

      <EnablePlatformProtectionModal
        open={enabling}
        onOpenChange={setEnabling}
        onEnabled={() => void refreshStatus()}
      />
      <ChangePasswordModal open={changingPassword} onOpenChange={setChangingPassword} />
    </div>
  );
}
