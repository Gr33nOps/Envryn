//! The IPC surface.
//!
//! This is the entire boundary between the UI and the vault. Every command
//! here is a deliberate widening of what the frontend can do, so the file is
//! meant to stay short and to be the obvious place a reviewer looks.
//!
//! Rules for anything added here:
//!
//! * No command returns a key, a KDF parameter, or a wrapped blob.
//! * No command takes a filesystem path that redirects *the vault's own*
//!   storage location -- that is always derived from the OS app-data
//!   directory, never supplied by the caller, so a compromised webview cannot
//!   redirect vault reads or writes elsewhere. `backup_create` and
//!   `backup_restore` are the one place a path *does* cross this boundary,
//!   and it names a destination or source for an explicit user-chosen
//!   export/import file, not the vault -- the same distinction a native
//!   "save as" dialog would draw.
//! * Errors returned to the UI carry no detail that distinguishes "no vault"
//!   from "wrong password" (INV-006).
//! * There is no bulk reveal: `secret_list` returns summaries that cannot
//!   hold a value, and `secret_reveal` is single-record. `backup_create` is
//!   the one deliberate exception -- a backup is a bulk export by definition
//!   -- and it grants no capability an attacker with unlock access does not
//!   already have via repeated `secret_reveal` calls; see
//!   `envryn_core::vault::Vault::export_all`.

use std::io::Write;
use std::sync::Mutex;

use envryn_core::model::{
    NewSecret, SecretId, SecretRecord, SecretSummary, SecretUpdate, VaultProject,
};
use envryn_core::vault::Vault;
use envryn_core::{crypto::kdf, Error};
use serde::Serialize;
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
use zeroize::Zeroizing;

use crate::settings;

#[cfg(target_os = "android")]
use envryn_android_clipboard::SensitiveClipboardExt;

/// Error shape crossing to the UI.
///
/// A code the UI can branch on plus an already-safe message. Deliberately not
/// `#[from] envryn_core::Error` with its `Debug` -- an accidental `{:?}` in a
/// serialiser is exactly how internal detail escapes.
#[derive(Debug, Serialize)]
pub struct IpcError {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl From<Error> for IpcError {
    fn from(err: Error) -> Self {
        let code = match err {
            Error::AuthenticationFailed => "auth_failed",
            Error::Locked => "locked",
            Error::VaultExists => "vault_exists",
            Error::VaultNotFound => "vault_not_found",
            Error::NotFound => "not_found",
            Error::InvalidInput(_) => "invalid_input",
            Error::UnsupportedVersion { .. } => "unsupported_version",
            Error::DecryptionFailed => "decryption_failed",
            Error::PlatformUnavailable => "platform_unavailable",
            _ => "internal",
        };
        Self {
            message: err.user_message(),
            code,
        }
    }
}

pub(crate) type IpcResult<T> = std::result::Result<T, IpcError>;

pub(crate) fn internal(message: &str) -> IpcError {
    IpcError {
        code: "internal",
        message: message.to_string(),
    }
}

pub(crate) fn invalid(message: &str) -> IpcError {
    IpcError {
        code: "invalid_input",
        message: message.to_string(),
    }
}

/// Vault state, guarded so concurrent commands cannot observe a half-unlocked
/// vault. A poisoned lock is treated as locked rather than unwrapped: losing
/// access is recoverable, continuing with unknown state is not.
#[derive(Default)]
pub struct VaultState(pub Mutex<Option<Vault>>);

impl VaultState {
    pub(crate) fn is_unlocked(&self) -> bool {
        self.0
            .lock()
            .map(|g| g.as_ref().is_some_and(Vault::is_unlocked))
            .unwrap_or(false)
    }

    /// Lock and drop the vault, releasing its database file.
    pub(crate) fn close(&self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(vault) = guard.as_mut() {
                vault.lock();
            }
            *guard = None;
        }
    }

    pub(crate) fn with<T>(&self, f: impl FnOnce(&mut Vault) -> Result<T, Error>) -> IpcResult<T> {
        let mut guard = self
            .0
            .lock()
            .map_err(|_| internal("vault state unavailable"))?;
        let vault = guard.as_mut().ok_or(Error::Locked)?;
        Ok(f(vault)?)
    }

    pub(crate) fn install(&self, vault: Vault) -> IpcResult<()> {
        let mut guard = self
            .0
            .lock()
            .map_err(|_| internal("vault state unavailable"))?;
        *guard = Some(vault);
        Ok(())
    }
}

/// Give a freshly opened vault this installation's id for ordering its writes.
///
/// Never a reason to refuse the unlock: the identity file is separate from the
/// vault, and losing it costs sync, not the user's secrets.
pub(crate) fn assign_device_id(app: &tauri::AppHandle, vault: &mut Vault) -> Result<(), Error> {
    match crate::sync::local_device_id(app) {
        Ok(id) => vault.set_local_device_id(id),
        Err(_) => vault.use_fallback_device_id(),
    }
}

/// Where the vault file lives.
///
/// Derived from the OS app-data directory, never supplied by the caller. This
/// is why no IPC command accepts a path for this -- see the module docs.
pub(crate) fn vault_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, IpcError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| internal("could not locate the application data directory"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|_| internal("could not create the application data directory"))?;
    Ok(dir.join("envryn.db"))
}

#[derive(Serialize, ts_rs::TS)]
#[ts(export)]
pub struct VaultStatus {
    pub exists: bool,
    pub unlocked: bool,
    /// Whether this OS build supports a platform key at all -- used to decide
    /// whether the settings UI offers the option.
    pub platform_protection_available: bool,
    /// Whether *this* vault currently has the platform slot set up. Readable
    /// while locked, since it decides whether the unlock screen should offer
    /// "unlock with this Windows account" before anything has been typed.
    pub platform_protection_enabled: bool,
    /// Whether Windows Hello for Apps is available on this machine
    /// (hardware plus an enrolled biometric/PIN) -- used to decide whether
    /// Settings offers the Hello-gate option at all. Not the same question
    /// as `platform_protection_available`: a machine can have DPAPI (every
    /// Windows install does) without having Windows Hello enrolled.
    pub hello_gate_available: bool,
    /// Whether *this* vault currently requires the Windows Hello gate before
    /// its platform-slot unlock. See `platform::hello`'s module doc for what
    /// this does and does not cryptographically guarantee.
    pub hello_gate_enabled: bool,
    /// Stored secrets that could not be read and are missing from the list.
    /// Zero while locked.
    pub unreadable_records: usize,
}

// Commands that can take a while (key derivation, a Windows Hello prompt, or
// waiting for the vault while one of those runs) are `command(async)`. A plain
// command runs on the main thread and freezes the window until it returns.
#[tauri::command(async)]
pub fn vault_status(app: tauri::AppHandle, state: State<'_, VaultState>) -> IpcResult<VaultStatus> {
    let path = vault_path(&app)?;
    let exists = Vault::exists_at(&path);
    let unlocked = state.is_unlocked();
    let unreadable_records = state.with(|v| v.unreadable_records()).unwrap_or(0);

    let on_disk = exists.then(|| Vault::open(&path).ok()).flatten();
    let platform_protection_enabled = on_disk
        .as_ref()
        .is_some_and(|v| v.platform_protection_enabled().unwrap_or(false));
    let hello_gate_enabled = on_disk
        .as_ref()
        .is_some_and(|v| v.hello_gate_enabled().unwrap_or(false));

    Ok(VaultStatus {
        exists,
        unlocked,
        platform_protection_available: envryn_core::platform::dpapi_available(),
        platform_protection_enabled,
        hello_gate_available: envryn_core::platform::hello_supported(),
        hello_gate_enabled,
        unreadable_records,
    })
}

#[tauri::command(async)]
pub fn vault_create(
    app: tauri::AppHandle,
    state: State<'_, VaultState>,
    password: String,
) -> IpcResult<()> {
    // Take ownership immediately so the plaintext password is wiped on drop
    // rather than living until the String the deserialiser made is reclaimed.
    let password = Zeroizing::new(password);

    if password.len() < 8 {
        return Err(invalid(
            "Your master password must be at least 8 characters.",
        ));
    }

    let path = vault_path(&app)?;
    // Calibrated per device, so a fast desktop gets stronger parameters than a
    // budget phone without either becoming unusable.
    let params = kdf::calibrate(700);
    let mut vault = Vault::create(&path, &password, params)?;
    assign_device_id(&app, &mut vault)?;
    state.install(vault)
}

#[tauri::command(async)]
pub fn vault_unlock(
    app: tauri::AppHandle,
    state: State<'_, VaultState>,
    password: String,
) -> IpcResult<()> {
    let password = Zeroizing::new(password);
    let path = vault_path(&app)?;

    let mut vault = Vault::open(&path)?;
    vault.unlock(&password)?;
    assign_device_id(&app, &mut vault)?;
    state.install(vault)
}

/// Unlock using the platform slot instead of the master password. Only
/// reachable when `vault_status` already reported the slot enabled.
///
/// If this vault has the Windows Hello gate enabled, `platform::hello_verify`
/// runs first and must succeed (a real OS biometric/PIN prompt) before the
/// DPAPI unwrap is even attempted -- see `platform::hello`'s module doc for
/// what that gate does and does not guarantee.
#[tauri::command(async)]
pub fn vault_unlock_with_platform(
    app: tauri::AppHandle,
    state: State<'_, VaultState>,
) -> IpcResult<()> {
    let path = vault_path(&app)?;
    let mut vault = Vault::open(&path)?;
    if vault.hello_gate_enabled()? {
        envryn_core::platform::hello_verify()?;
    }
    vault.unlock_with_platform()?;
    assign_device_id(&app, &mut vault)?;
    state.install(vault)
}

/// Lock the vault. Infallible from the UI's point of view: a lock request must
/// never leave the vault open because bookkeeping failed.
#[tauri::command(async)]
pub fn vault_lock(state: State<'_, VaultState>) {
    state.close();
}

/// Enable the platform slot: unlock without the master password, tied to the
/// current Windows user account. Requires the current master password again
/// -- enabling an alternate route into the vault deserves the same friction
/// as changing the primary one.
#[tauri::command(async)]
pub fn vault_enable_platform_protection(
    state: State<'_, VaultState>,
    password: String,
) -> IpcResult<()> {
    let password = Zeroizing::new(password);
    state.with(|v| v.enable_platform_protection(&password))
}

/// Disable the platform slot. Never touches the password slot, so this can
/// never be the operation that locks someone out (INV-007).
#[tauri::command(async)]
pub fn vault_disable_platform_protection(state: State<'_, VaultState>) -> IpcResult<()> {
    state.with(Vault::disable_platform_protection)?;
    // The gate went with the slot, so its Windows credential is unused now.
    let _ = envryn_core::platform::hello_forget();
    Ok(())
}

/// Turn on the Windows Hello gate in front of the platform slot. Requires
/// the platform slot to already be enabled, and triggers the OS Windows
/// Hello enrollment/consent UI (`platform::hello_enroll`). See
/// `platform::hello`'s module doc for exactly what this does and does not
/// guarantee -- it is a UX/authentication gate, not a stronger key wrap.
#[tauri::command(async)]
pub fn vault_enable_hello_gate(state: State<'_, VaultState>) -> IpcResult<()> {
    state.with(|v| v.check_hello_gate_allowed())?;
    // Without holding the vault: the prompt can sit open for minutes, and
    // auto-lock must still work meanwhile.
    envryn_core::platform::hello_enroll()?;
    state.with(Vault::enable_hello_gate)
}

/// Turn off the Windows Hello gate. The platform slot itself is untouched.
#[tauri::command(async)]
pub fn vault_disable_hello_gate(state: State<'_, VaultState>) -> IpcResult<()> {
    state.with(Vault::disable_hello_gate)?;
    // Best-effort: the setting is what gates unlock. The credential may already
    // be gone, removed through Windows' own settings.
    let _ = envryn_core::platform::hello_forget();
    Ok(())
}

/// Change the master password. Requires the current one; see
/// `Vault::change_password` for why this rewraps the VMK rather than
/// re-encrypting every record.
#[tauri::command(async)]
pub fn vault_change_password(
    state: State<'_, VaultState>,
    current_password: String,
    new_password: String,
) -> IpcResult<()> {
    let new_password = Zeroizing::new(new_password);
    if new_password.len() < 8 {
        return Err(invalid(
            "Your new master password must be at least 8 characters.",
        ));
    }
    let current_password = Zeroizing::new(current_password);
    let params = kdf::calibrate(700);
    state.with(|v| v.change_password(&current_password, &new_password, params))
}

/// List records as summaries.
///
/// The return type has no field capable of holding secret material, so this
/// command cannot leak a value regardless of how the UI uses the result.
#[tauri::command(async)]
pub fn secret_list(state: State<'_, VaultState>) -> IpcResult<Vec<SecretSummary>> {
    state.with(|v| v.list())
}

#[tauri::command(async)]
pub fn secret_search(state: State<'_, VaultState>, query: String) -> IpcResult<Vec<SecretSummary>> {
    state.with(|v| v.search(&query))
}

#[tauri::command(async)]
pub fn project_list(state: State<'_, VaultState>) -> IpcResult<Vec<VaultProject>> {
    state.with(|vault| vault.list_projects())
}

#[tauri::command(async)]
pub fn project_create(state: State<'_, VaultState>, name: String) -> IpcResult<VaultProject> {
    state.with(|vault| vault.create_project(&name))
}

/// Rename a project and move every secret filed under it. Identified by its
/// current name, like `project_delete`, because a project that only exists as a
/// label on older secrets has no id.
#[tauri::command(async)]
pub fn project_rename(
    state: State<'_, VaultState>,
    name: String,
    new_name: String,
) -> IpcResult<VaultProject> {
    state.with(|vault| vault.rename_project_by_name(&name, &new_name))
}

/// Delete a project and every secret filed under it, returning how many
/// secrets were removed. The deletions sync to paired devices as tombstones.
#[tauri::command(async)]
pub fn project_delete(state: State<'_, VaultState>, name: String) -> IpcResult<usize> {
    state.with(|vault| vault.delete_project(&name))
}

/// Reveal one record's secret material.
///
/// Deliberately separate from `secret_list` and deliberately single-record:
/// there is no bulk reveal, so no single call can drain the vault.
#[tauri::command(async)]
pub fn secret_reveal(state: State<'_, VaultState>, id: String) -> IpcResult<SecretRecord> {
    let id = SecretId::parse(&id)?;
    state.with(|v| v.reveal(id))
}

#[tauri::command(async)]
pub fn secret_create(state: State<'_, VaultState>, input: NewSecret) -> IpcResult<SecretSummary> {
    state.with(|v| v.create_secret(input))
}

#[tauri::command(async)]
pub fn secret_update(
    state: State<'_, VaultState>,
    id: String,
    update: SecretUpdate,
) -> IpcResult<SecretSummary> {
    let id = SecretId::parse(&id)?;
    state.with(|v| v.update_secret(id, update))
}

#[tauri::command(async)]
pub fn secret_delete(state: State<'_, VaultState>, id: String) -> IpcResult<()> {
    let id = SecretId::parse(&id)?;
    state.with(|v| v.delete_secret(id))
}

#[tauri::command(async)]
pub fn secret_duplicates(state: State<'_, VaultState>, id: String) -> IpcResult<Vec<String>> {
    let id = SecretId::parse(&id)?;
    state.with(|v| {
        Ok(v.duplicates_of(id)?
            .into_iter()
            .map(|i| i.to_string())
            .collect())
    })
}

/// Preserved sync conflicts for one record (INV-109) -- the losing side(s)
/// of a genuine concurrent edit, kept rather than silently discarded. The
/// live value returned by `secret_reveal`/`secret_list` already reflects
/// whichever side won the original tiebreak.
#[tauri::command(async)]
pub fn secret_conflicts(
    state: State<'_, VaultState>,
    id: String,
) -> IpcResult<Vec<envryn_core::vault::ConflictSummary>> {
    let id = SecretId::parse(&id)?;
    state.with(|v| v.list_conflicts(id))
}

/// Total preserved conflicts across the vault, for a summary badge.
#[tauri::command(async)]
pub fn conflict_count(state: State<'_, VaultState>) -> IpcResult<i64> {
    state.with(|v| v.count_conflicts())
}

/// Every preserved conflict across the vault, for a review screen -- unlike
/// `secret_conflicts`, not scoped to a caller-supplied id.
#[tauri::command(async)]
pub fn conflict_list_all(
    state: State<'_, VaultState>,
) -> IpcResult<Vec<envryn_core::vault::ConflictSummary>> {
    state.with(|v| v.list_all_conflicts())
}

/// Keep a preserved conflict as a brand-new record.
#[tauri::command(async)]
pub fn conflict_recover(
    state: State<'_, VaultState>,
    conflict_id: String,
) -> IpcResult<SecretSummary> {
    state.with(|v| v.recover_conflict(&conflict_id))
}

/// Discard a preserved conflict -- the user reviewed it and does not want to
/// keep the losing side.
#[tauri::command(async)]
pub fn conflict_discard(state: State<'_, VaultState>, conflict_id: String) -> IpcResult<()> {
    state.with(|v| v.discard_conflict(&conflict_id))
}

/// Open the download page in the user's browser, which says whether this
/// version is the newest.
///
/// Envryn makes no request itself. The address is fixed here rather than
/// passed in, so the UI cannot open anything else. The version travels in the
/// fragment, which a browser never sends to the server.
#[tauri::command(async)]
pub fn updates_open(app: tauri::AppHandle) -> IpcResult<()> {
    let url = format!(
        "https://gr33nops.github.io/Envryn/#installed={}",
        app.package_info().version
    );

    #[cfg(target_os = "android")]
    app.sensitive_clipboard()
        .open_in_browser(url)
        .map_err(|_| internal("No browser is available."))?;

    #[cfg(not(target_os = "android"))]
    envryn_core::platform::open_in_browser(&url)
        .map_err(|_| internal("No browser is available."))?;

    Ok(())
}

/// The secret Envryn last put on the clipboard, until it is cleared, with a
/// number that goes up on every copy.
#[derive(Default)]
pub struct ClipboardState(Mutex<(u64, Option<Zeroizing<String>>)>);

/// Clear the clipboard if it still holds the secret Envryn last copied.
pub(crate) fn clear_copied_secret(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<ClipboardState>() else {
        return;
    };
    let copied = state.0.lock().ok().and_then(|mut guard| guard.1.take());
    let Some(value) = copied else { return };

    #[cfg(not(target_os = "android"))]
    let _ = envryn_core::platform::clear_clipboard_if_matches(&value);

    #[cfg(target_os = "android")]
    if app
        .sensitive_clipboard()
        .read_text()
        .is_ok_and(|current| current == *value)
    {
        let _ = app.sensitive_clipboard().clear();
    }
}

/// Copy a value to the clipboard, tagged to skip clipboard history and cloud
/// sync, and scheduled to clear itself after the configured delay.
///
/// The value crosses the IPC boundary once, here, and is never returned to
/// the UI again -- the caller already has it (this is always called
/// immediately after a `secret_reveal`), so there is nothing to hand back.
#[tauri::command(async)]
pub fn clipboard_copy(
    app: tauri::AppHandle,
    clipboard: State<'_, ClipboardState>,
    value: String,
) -> IpcResult<()> {
    let value = Zeroizing::new(value);
    #[cfg(windows)]
    envryn_core::platform::set_clipboard_text_excluded(&value)?;

    #[cfg(target_os = "android")]
    app.sensitive_clipboard()
        .write_sensitive_text(value.to_string())
        .map_err(|_| internal("Clipboard is unavailable."))?;

    #[cfg(not(any(windows, target_os = "android")))]
    return Err(Error::PlatformUnavailable.into());

    let clear_after =
        std::time::Duration::from_secs(u64::from(settings::load(&app).clipboard_clear_seconds));

    let copy = {
        let mut guard = clipboard
            .0
            .lock()
            .map_err(|_| internal("clipboard state unavailable"))?;
        guard.0 += 1;
        guard.1 = Some(value);
        guard.0
    };

    // Fire-and-forget: the command returns immediately, and a failure to
    // clear later has no meaningful way to report back to a call that has
    // already completed. The "only clear if the clipboard still holds
    // exactly what we put there" safety property lives in
    // `envryn_core::platform::clear_clipboard_if_matches`, which has a real
    // test against the real OS clipboard -- this command's own `AppHandle`
    // parameter keeps it out of `tauri::test::MockRuntime`'s reach, so the
    // logic that actually matters is tested one layer down instead.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(clear_after).await;
        // Copying again, even the same value, starts a full new delay; only
        // the newest copy's timer may clear.
        let is_latest = app
            .try_state::<ClipboardState>()
            .is_some_and(|state| state.0.lock().is_ok_and(|guard| guard.0 == copy));
        if is_latest {
            clear_copied_secret(&app);
        }
    });

    Ok(())
}

#[derive(Serialize, ts_rs::TS)]
#[ts(export)]
pub struct RestoreSummary {
    pub restored: usize,
}

/// File extension for Envryn backups, offered as the Save dialog's filter.
const BACKUP_EXTENSION: &str = "envrynbk";

/// A human-readable label for where a dialog-chosen file lives. On Android the
/// dialog returns a `content://` URI whose text means nothing to a person.
fn describe_location(path: &FilePath) -> String {
    match path {
        FilePath::Path(p) => p.display().to_string(),
        FilePath::Url(_) => "the location you chose".to_string(),
    }
}

/// Encrypt every record into a backup file and let the user choose where to
/// save it with the platform's own Save dialog (a system file picker on
/// Android, so Downloads or a cloud drive both work). Returns where it was
/// saved, or `None` if the dialog was cancelled.
///
/// This replaces a typed file path, which failed for any folder that did not
/// exist yet and could not work at all on Android's sandboxed storage.
#[tauri::command]
pub async fn backup_create(
    app: tauri::AppHandle,
    state: State<'_, VaultState>,
    password: String,
) -> IpcResult<Option<String>> {
    let password = Zeroizing::new(password);
    if password.len() < 8 {
        return Err(invalid(
            "Your backup password must be at least 8 characters.",
        ));
    }
    let mut records = state.with(|v| v.export_all())?;
    let file = tauri::async_runtime::spawn_blocking(move || {
        let file = envryn_core::backup::create(&records, &password);
        envryn_core::model::wipe_records(&mut records);
        file
    })
    .await
    .map_err(|_| internal("backup task failed"))??;
    let file_name = format!(
        "envryn-backup-{}.{BACKUP_EXTENSION}",
        time::OffsetDateTime::now_utc().date()
    );

    tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file().set_file_name(file_name);
        #[cfg(desktop)]
        let dialog = dialog.add_filter("Envryn backup", &[BACKUP_EXTENSION]);
        let Some(target) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let label = describe_location(&target);
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        let mut out = app
            .fs()
            .open(target, options)
            .map_err(|_| internal("Could not save the backup there. Choose another location."))?;
        out.write_all(&file)
            .and_then(|()| out.sync_all())
            .map_err(|_| {
                internal("Could not finish writing the backup. Choose another location.")
            })?;
        Ok(Some(label))
    })
    .await
    .map_err(|_| internal("backup task failed"))?
}

/// Restore a backup chosen with the platform's Open dialog, replacing the
/// current vault. Returns `None` if the dialog was cancelled.
///
/// The backup is read and decrypted, and the restored vault built in full
/// under a temporary name, *before* anything is touched: a wrong backup
/// password, a bad record or a full disk leaves the current vault open and
/// unchanged. Only then is the current vault closed -- its SQLite connection
/// must be released first, or Windows refuses to move the open file aside --
/// and its files (with WAL/SHM sidecars) renamed with a timestamp rather than
/// deleted, so a mistaken restore is still recoverable. If that swap fails,
/// the original files are moved back and the UI is told the vault is locked.
/// Restoring always sets a *new* master password -- see `envryn_core::backup`
/// for why a backup never carries the original one.
#[tauri::command]
pub async fn backup_restore(
    app: tauri::AppHandle,
    state: State<'_, VaultState>,
    backup_password: String,
    new_master_password: String,
) -> IpcResult<Option<RestoreSummary>> {
    let new_master_password = Zeroizing::new(new_master_password);
    if new_master_password.len() < 8 {
        return Err(invalid(
            "Your new master password must be at least 8 characters.",
        ));
    }

    let picker_app = app.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let Some(source) = picker_app.dialog().file().blocking_pick_file() else {
            return Ok(None);
        };
        picker_app
            .fs()
            .read(source)
            .map(Some)
            .map_err(|_| invalid("Could not read that backup file."))
    })
    .await
    .map_err(|_| internal("restore task failed"))??;
    let Some(bytes) = bytes else {
        return Ok(None);
    };

    // Decrypt first (Argon2id, deliberately slow) off the async runtime, so a
    // wrong backup password fails here with the current vault untouched.
    let backup_password = Zeroizing::new(backup_password);
    let records = tauri::async_runtime::spawn_blocking(move || {
        envryn_core::backup::restore(&bytes, &backup_password)
    })
    .await
    .map_err(|_| internal("restore task failed"))??;

    let vault_path = vault_path(&app)?;
    let restored = records.len();
    let build_path = vault_path.clone();
    let (staged, new_master_password) = tauri::async_runtime::spawn_blocking(move || {
        build_restored_vault(&build_path, &new_master_password, records)
            .map(|staged| (staged, new_master_password))
    })
    .await
    .map_err(|_| internal("restore task failed"))??;

    // Close the current vault so its database file is not held open.
    state.close();
    let swap_app = app.clone();
    let opened = tauri::async_runtime::spawn_blocking(move || {
        swap_in_restored_vault(&vault_path, &staged)?;
        let mut vault = Vault::open(&vault_path)?;
        vault.unlock(&new_master_password)?;
        assign_device_id(&swap_app, &mut vault)?;
        Ok::<Vault, IpcError>(vault)
    })
    .await
    .map_err(|_| internal("restore task failed"))
    .and_then(|result| result)
    .and_then(|vault| state.install(vault));
    if let Err(error) = opened {
        // The vault is closed now, whichever file is in place. Say so, or the
        // UI goes on showing an open vault in which nothing works.
        let _ = app.emit("vault-locked", ());
        return Err(error);
    }
    Ok(Some(RestoreSummary { restored }))
}

/// The files SQLite keeps for one database.
const DB_SUFFIXES: [&str; 3] = ["", "-wal", "-shm"];

fn with_suffix(path: &std::path::Path, suffix: &str) -> std::path::PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

/// Remove a vault Envryn itself just created and could not finish setting up.
pub(crate) fn remove_vault_files(path: &std::path::Path) {
    for suffix in DB_SUFFIXES {
        let _ = std::fs::remove_file(with_suffix(path, suffix));
    }
}

/// Create the restored vault next to the current one, complete and closed.
/// Returns where it is.
fn build_restored_vault(
    vault_path: &std::path::Path,
    new_master_password: &Zeroizing<String>,
    records: Vec<envryn_core::model::SecretRecord>,
) -> IpcResult<std::path::PathBuf> {
    let staged = with_suffix(vault_path, ".restoring");
    // Left over from an interrupted restore; never a vault anyone has used.
    remove_vault_files(&staged);

    let built =
        Vault::create(&staged, new_master_password, kdf::calibrate(700)).and_then(|mut vault| {
            vault.import_records(records)?;
            vault.lock();
            Ok(())
        });
    if let Err(error) = built {
        remove_vault_files(&staged);
        return Err(error.into());
    }
    Ok(staged)
}

/// Move the closed vault's files aside (timestamped, never deleted) and the
/// restored vault into their place, moving the originals back if any step
/// fails.
fn swap_in_restored_vault(vault_path: &std::path::Path, staged: &std::path::Path) -> IpcResult<()> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut moved = Vec::new();
    let swapped = (|| {
        for suffix in DB_SUFFIXES {
            let src = with_suffix(vault_path, suffix);
            if src.exists() {
                let dst = with_suffix(vault_path, &format!("{suffix}.pre-restore-{stamp}"));
                std::fs::rename(&src, &dst)?;
                moved.push((src, dst));
            }
        }
        std::fs::rename(staged, vault_path)
    })();
    if swapped.is_err() {
        for (src, dst) in moved.iter().rev() {
            let _ = std::fs::rename(dst, src);
        }
        remove_vault_files(staged);
        return Err(internal(
            "Could not replace the current vault, so it was left as it was. Close other Envryn windows and try again.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn password() -> Zeroizing<String> {
        Zeroizing::new("a test password".to_string())
    }

    #[test]
    fn a_restore_that_cannot_swap_puts_the_original_back() -> Result<(), Box<dyn std::error::Error>>
    {
        let dir = std::env::temp_dir().join(format!("envryn-swap-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("envryn.db");
        std::fs::write(&path, b"original")?;

        let missing = dir.join("never-built.db");
        assert!(swap_in_restored_vault(&path, &missing).is_err());
        assert_eq!(std::fs::read(&path)?, b"original");

        std::fs::write(&missing, b"restored")?;
        assert!(swap_in_restored_vault(&path, &missing).is_ok());
        assert_eq!(std::fs::read(&path)?, b"restored");
        let kept = std::fs::read_dir(&dir)?
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().contains("pre-restore"));
        assert!(kept, "the replaced vault must be kept, not deleted");
        std::fs::remove_dir_all(&dir)?;
        Ok(())
    }

    #[test]
    fn a_staged_restore_is_complete_and_leaves_no_sidecar_files(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let dir = std::env::temp_dir().join(format!("envryn-stage-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("envryn.db");
        let mut source = Vault::create(&dir.join("s.db"), &password(), kdf::KdfParams::MINIMUM)?;
        source.create_secret(envryn_core::vault::api_key(
            "K",
            "P",
            envryn_core::model::Environment::Production,
            "v",
        ))?;
        let Ok(staged) = build_restored_vault(&path, &password(), source.export_all()?) else {
            return Err("the restored vault was not built".into());
        };
        assert!(!with_suffix(&staged, "-wal").exists());
        assert!(!path.exists(), "nothing is in place until the swap");

        assert!(swap_in_restored_vault(&path, &staged).is_ok());
        let mut vault = Vault::open(&path)?;
        vault.unlock(&password())?;
        assert_eq!(vault.count()?, 1);
        drop(vault);
        drop(source);
        std::fs::remove_dir_all(&dir)?;
        Ok(())
    }
}
