import * as React from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Eye, EyeOff } from "lucide-react";
import { Button, Field, FormError, IconButton, Input } from "@/components/envryn/ui";
import { LogoMark } from "@/components/envryn/Logo";
import { PasswordStrengthMeter } from "@/components/envryn/PasswordStrengthMeter";
import {
  IpcError,
  listenPairingEvents,
  pairingCancel,
  pairingConfirm,
  pairingJoinStart,
  vaultCreate,
  vaultStatus,
  vaultLock,
  vaultUnlock,
  vaultUnlockWithPlatform,
  type PairingFailed,
  type PairingSasReady,
} from "@/lib/ipc";
import { joinDetailsError } from "@/lib/pairing";

export const Route = createFileRoute("/")({
  component: Unlock,
});

/**
 * Which form to show: unlocking an existing vault, creating the first one,
 * or joining one an already-paired device is hosting. "join" is only
 * reachable from "create" -- a device that already has a vault pairs new
 * *peers* from the Devices page instead (`apps/ui/src/routes/vault/devices.tsx`),
 * which plays the opposite (host) role in the same protocol.
 */
type Mode = "loading" | "unlock" | "create" | "join";

const MIN_PASSWORD = 8;

/**
 * The door to the vault: a solid field of the brand's green with the mark cut
 * into it. The green takes whatever height the form leaves, so on a phone it
 * folds away when the keyboard opens.
 */
function Door({
  title,
  body,
  children,
}: Readonly<{ title: string; body: string; children: React.ReactNode }>) {
  return (
    <main className="flex h-full bg-background phone:flex-col phone:overflow-y-auto">
      <div className="flex w-[42%] shrink-0 items-center justify-center overflow-hidden bg-primary phone:min-h-[calc(112px+env(safe-area-inset-top))] phone:w-full phone:flex-1 phone:basis-0 phone:pt-[env(safe-area-inset-top)]">
        <LogoMark className="h-[min(46vh,320px)] text-primary-foreground phone:h-[62%] phone:max-h-[220px]" />
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto phone:flex-none phone:overflow-visible">
        <div className="flex min-h-full items-center px-[clamp(32px,7vw,96px)] py-8 phone:block phone:px-6 phone:pb-[calc(24px+env(safe-area-inset-bottom))] phone:pt-7">
          <div className="w-full max-w-[380px] phone:mx-auto phone:max-w-[480px]">
            <h1 className="heading text-xl">{title}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{body}</p>
            {children}
          </div>
        </div>
      </div>
    </main>
  );
}

/** The join-existing-vault flow, extracted so `Unlock` doesn't carry its state and control flow. */
function JoinVaultView({ onCancel }: Readonly<{ onCancel: () => void }>) {
  const navigate = useNavigate();
  const [joinStage, setJoinStage] = React.useState<
    "form" | "connecting" | "confirming" | "joining"
  >("form");
  const [joinAddress, setJoinAddress] = React.useState("");
  const [joinPort, setJoinPort] = React.useState("");
  const [joinCode, setJoinCode] = React.useState("");
  const [joinPassword, setJoinPassword] = React.useState("");
  const [joinConfirmPassword, setJoinConfirmPassword] = React.useState("");
  const [joinSas, setJoinSas] = React.useState<PairingSasReady | null>(null);
  const [joinError, setJoinError] = React.useState<string | null>(null);
  const joinUnlistenRef = React.useRef<(() => void) | null>(null);
  /** Goes up with every start and stop, so a slow start can tell it is out of date. */
  const attempt = React.useRef(0);
  const running = React.useRef(false);

  /** Stop listening, and tell the core to drop the connection if there is one. */
  const stop = React.useCallback(() => {
    attempt.current += 1;
    joinUnlistenRef.current?.();
    joinUnlistenRef.current = null;
    if (running.current) void pairingCancel().catch(() => undefined);
    running.current = false;
  }, []);

  React.useEffect(() => stop, [stop]);

  /** A failed session cannot be resumed, so go back to where a new one starts. */
  function failJoin(message: string) {
    stop();
    setJoinSas(null);
    setJoinPassword("");
    setJoinConfirmPassword("");
    setJoinCode("");
    setJoinError(message);
    setJoinStage("form");
  }

  async function startJoin(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (joinStage !== "form") return;
    const problem = joinDetailsError(joinAddress, joinPort, joinCode);
    setJoinError(problem);
    if (problem) return;

    stop();
    const current = attempt.current;
    setJoinStage("connecting");
    try {
      const unlisten = await listenPairingEvents({
        onSasReady: (event: PairingSasReady) => {
          setJoinSas(event);
          setJoinStage("confirming");
        },
        onFailed: (event: PairingFailed) => {
          running.current = false;
          failJoin(event.message);
        },
        onComplete: () => {
          running.current = false;
          void navigate({ to: "/vault", replace: true });
        },
      });
      if (attempt.current !== current) {
        unlisten();
        return;
      }
      joinUnlistenRef.current = unlisten;
      running.current = true;
      await pairingJoinStart(joinAddress.trim(), Number(joinPort), joinCode.replace(/\s/g, ""));
    } catch (err) {
      if (attempt.current !== current) return;
      failJoin(err instanceof IpcError ? err.message : "Could not reach that device.");
    }
  }

  async function confirmJoin(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (joinPassword.length < MIN_PASSWORD) {
      setJoinError(`Choose a master password of at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (joinPassword !== joinConfirmPassword) {
      setJoinError("Those passwords do not match.");
      return;
    }
    setJoinStage("joining");
    setJoinError(null);
    try {
      await pairingConfirm(joinPassword);
      // Outcome arrives as pairing://complete (navigates away above) or
      // pairing://failed (handled by the listener already registered).
    } catch (err) {
      failJoin(err instanceof IpcError ? err.message : "Could not complete pairing.");
    }
  }

  function cancelJoin() {
    stop();
    onCancel();
  }

  const confirmingOrJoining = joinStage === "confirming" || joinStage === "joining";

  return (
    <Door
      title={confirmingOrJoining ? "Is this your device?" : "Join an existing vault"}
      body={
        confirmingOrJoining
          ? "Continue only if the other device shows this same code. Then choose a master password for this one."
          : "On the device that has the vault, open Devices, choose Pair a device, and enter what it shows. Both must be on the same network."
      }
    >
      {confirmingOrJoining ? (
        <form onSubmit={(event) => void confirmJoin(event)} className="mt-6 space-y-4">
          <div className="rounded-lg bg-chrome px-4 py-4 text-center">
            <div className="text-sm text-muted-foreground">Verification code</div>
            <div className="mt-1 font-mono text-[34px] font-medium leading-tight tracking-[0.12em]">
              {joinSas?.sas ?? "······"}
            </div>
            {joinSas?.peer_fingerprint_display ? (
              <div className="mt-1 break-all font-mono text-xs text-muted-foreground">
                {joinSas.peer_fingerprint_display}
              </div>
            ) : null}
          </div>
          <Field
            label="New master password for this device"
            hint={`At least ${MIN_PASSWORD} characters.`}
          >
            <Input
              type="password"
              autoFocus
              value={joinPassword}
              onChange={(event) => {
                setJoinPassword(event.target.value);
                setJoinError(null);
              }}
            />
            <PasswordStrengthMeter password={joinPassword} />
          </Field>
          <Field label="Confirm master password">
            <Input
              type="password"
              value={joinConfirmPassword}
              onChange={(event) => {
                setJoinConfirmPassword(event.target.value);
                setJoinError(null);
              }}
            />
          </Field>
          <FormError>{joinError}</FormError>
          <Button
            type="submit"
            variant="primary"
            size="block"
            loading={joinStage === "joining"}
            disabled={joinPassword.length === 0}
          >
            Trust device &amp; join vault
          </Button>
          <Button type="button" variant="ghost" size="block" onClick={cancelJoin}>
            Cancel
          </Button>
        </form>
      ) : (
        <form onSubmit={(event) => void startJoin(event)} className="mt-6 space-y-4">
          <div className="flex gap-3">
            <Field label="Address" className="min-w-0 flex-[2]">
              <Input
                inputMode="decimal"
                autoFocus
                placeholder="192.168.1.20"
                value={joinAddress}
                onChange={(event) => setJoinAddress(event.target.value)}
              />
            </Field>
            <Field label="Port" className="min-w-0 flex-1">
              <Input
                placeholder="51820"
                inputMode="numeric"
                value={joinPort}
                onChange={(event) => setJoinPort(event.target.value)}
              />
            </Field>
          </div>
          <Field label="Pairing code">
            <Input
              placeholder="6-digit code"
              inputMode="numeric"
              autoComplete="off"
              maxLength={9}
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value)}
            />
          </Field>
          <FormError>{joinError}</FormError>
          <Button type="submit" variant="primary" size="block" loading={joinStage === "connecting"}>
            Connect
          </Button>
          <Button type="button" variant="ghost" size="block" onClick={cancelJoin}>
            Cancel
          </Button>
        </form>
      )}
    </Door>
  );
}

function unlockErrorMessage(err: unknown): string {
  if (!(err instanceof IpcError)) return "Something went wrong. Your vault is unaffected.";
  if (err.code === "auth_failed") return "That password did not work. Please try again.";
  return err.message;
}

function Unlock() {
  const navigate = useNavigate();
  const [mode, setMode] = React.useState<Mode>("loading");
  const [value, setValue] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [showPassword, setShowPassword] = React.useState(false);
  const [platformUnlock, setPlatformUnlock] = React.useState(false);
  const [platformLoading, setPlatformLoading] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    vaultStatus()
      .then((status) => {
        if (cancelled) return;
        // This screen says the vault is locked, so make sure that is true.
        if (status.unlocked) void vaultLock().catch(() => undefined);
        setMode(status.exists ? "unlock" : "create");
        setPlatformUnlock(status.platform_protection_enabled);
      })
      .catch((err) => {
        if (cancelled) return;
        setMode("unlock");
        setError(err instanceof IpcError ? err.message : "Envryn could not start.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function unlockWithPlatform() {
    setError(null);
    setPlatformLoading(true);
    try {
      await vaultUnlockWithPlatform();
      await navigate({ to: "/vault", replace: true });
    } catch (err) {
      setError(
        err instanceof IpcError
          ? "That did not work. Try your master password instead."
          : "Something went wrong. Your vault is unaffected.",
      );
    } finally {
      setPlatformLoading(false);
    }
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (mode === "create" && value.length < MIN_PASSWORD) {
      setError(`Your master password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (mode === "create" && value !== confirm) {
      setError("Those passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      if (mode === "create") {
        await vaultCreate(value);
      } else {
        await vaultUnlock(value);
      }
      // Clear the password from React state the moment it is no longer needed.
      setValue("");
      setConfirm("");
      await navigate({ to: "/vault", replace: true });
    } catch (err) {
      setError(unlockErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  const creating = mode === "create";

  // Which screen this is takes a moment to find out. Showing one of them
  // meanwhile would flash the wrong instructions.
  if (mode === "loading") {
    return (
      <main className="h-full bg-primary">
        <span role="status" className="sr-only">
          Starting Envryn...
        </span>
      </main>
    );
  }

  if (mode === "join") {
    return <JoinVaultView onCancel={() => setMode("create")} />;
  }

  const passwordInput = (
    <div className="relative">
      <Input
        autoFocus
        type={showPassword ? "text" : "password"}
        aria-label="Master password"
        placeholder={creating ? undefined : "Master password"}
        className="pr-10 phone:pr-13"
        invalid={Boolean(error)}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
      />
      <IconButton
        label={showPassword ? "Hide password" : "Show password"}
        className="absolute right-0.5 top-1/2 -translate-y-1/2"
        onClick={() => setShowPassword((visible) => !visible)}
      >
        {showPassword ? <EyeOff /> : <Eye />}
      </IconButton>
    </div>
  );

  return (
    <Door
      title={creating ? "Set up Envryn" : "Unlock Envryn"}
      body={
        creating
          ? "Choose a master password for the vault on this device. It cannot be reset, so keep it somewhere safe."
          : "Your vault is locked and encrypted on this device."
      }
    >
      <form onSubmit={submit} className="mt-6 space-y-4">
        {creating ? (
          <>
            <Field
              label="Master password"
              hint={value ? undefined : `At least ${MIN_PASSWORD} characters.`}
            >
              {passwordInput}
              <PasswordStrengthMeter password={value} />
            </Field>
            <Field label="Confirm master password">
              <Input
                type={showPassword ? "text" : "password"}
                aria-label="Confirm master password"
                invalid={Boolean(error)}
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  setError(null);
                }}
              />
            </Field>
          </>
        ) : (
          passwordInput
        )}

        <FormError>{error}</FormError>

        <Button
          type="submit"
          variant="primary"
          size="block"
          loading={loading}
          disabled={value.length === 0}
        >
          {creating ? "Create vault" : "Unlock vault"}
        </Button>

        {platformUnlock && (
          <Button
            type="button"
            variant="secondary"
            size="block"
            loading={platformLoading}
            onClick={() => void unlockWithPlatform()}
          >
            Unlock with this Windows account
          </Button>
        )}

        {creating && (
          <Button type="button" variant="ghost" size="block" onClick={() => setMode("join")}>
            Join an existing vault instead
          </Button>
        )}
      </form>
    </Door>
  );
}
