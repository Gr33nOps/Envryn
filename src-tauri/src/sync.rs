//! Sync IPC: this device's identity, LAN peer discovery, pairing, trusted
//! device management, and manual sync sessions.
//!
//! Follows `ipc.rs`'s rules -- no command hands the UI a key, and errors
//! never distinguish "wrong password" from other failures. Pairing and sync
//! additionally never send vault key material anywhere until a human has
//! looked at the two devices' SAS values and confirmed they match; see
//! `envryn_core::sync::pairing`'s module doc for why that comparison, not
//! the transport, is what defeats an active machine-in-the-middle.
//!
//! **Scope note.** Sync only ever runs while this device's own vault is
//! unlocked -- there is no background listener that starts at app launch and
//! runs against a locked vault (`envryn_core::vault::Vault::trusted_fingerprints`'s
//! own doc comment already commits to this). The unlocked-vault UI calls
//! `sync_listen_start`, which accepts connections and advertises over mDNS
//! for that whole unlocked session. The accept loop checks the vault's lock
//! state on every iteration and stops itself the moment it locks, rather than
//! relying on every caller to remember to stop it.
//!
//! **Verification note.** The pairing and sync wire protocols themselves are
//! exercised with real loopback TCP and TLS in `envryn_core::sync`'s own
//! test suite. What is *not* exercised here is the interactive, two-human,
//! two-physical-device flow this module exists to drive -- there is no
//! second machine in this development environment. The background-thread
//! and event design below has been reviewed carefully but should be treated
//! as unverified until it has run against a second real device.

use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use envryn_core::model::TrustedDevice;
use envryn_core::storage::Store;
use envryn_core::sync::discovery::{order_peer_addresses, Discovery};
use envryn_core::sync::handshake;
use envryn_core::sync::identity::{DeviceIdentity, Fingerprint};
use envryn_core::sync::pairing::{open_vmk, seal_vmk};
use envryn_core::sync::protocol::{run_sync_session, SyncRole, SyncSessionResult};
use envryn_core::sync::transport::{
    certificate_fingerprint, client_config, placeholder_server_name, server_config,
    TrustedFingerprints,
};
use envryn_core::vault::Vault;
use envryn_core::{crypto::kdf, Error};
use rand::Rng;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use zeroize::Zeroizing;

use crate::ipc::{
    assign_device_id, internal, invalid, remove_vault_files, vault_path, IpcError, IpcResult,
    VaultState,
};

const PAIRING_CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
const PAIRING_CONFIRM_TIMEOUT: Duration = Duration::from_secs(90);
/// How long one pairing handshake message may take. Both sides send theirs
/// immediately, with no person involved.
const PAIRING_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the joining device waits for the vault key. It arrives only once
/// the person at the *other* device has compared codes, typed their password
/// and had it checked, so this has to outlast [`PAIRING_CONFIRM_TIMEOUT`].
const PAIRING_KEY_TIMEOUT: Duration = Duration::from_secs(150);
/// Connections that fail the handshake before the host gives up. Something
/// else on the network probing the port must not end the session.
const PAIRING_MAX_FAILED_HANDSHAKES: u32 = 5;
const DISCOVERY_BROWSE_TIMEOUT: Duration = Duration::from_secs(4);
/// How long a sync may go without a byte moving. Without a limit, a device
/// that drops off the network mid-sync would hold the session open forever.
const SYNC_IO_TIMEOUT: Duration = Duration::from_secs(30);
/// Incoming connections served at once. Anything on the network can open one,
/// before it has proved it is a paired device.
const MAX_INBOUND_SYNCS: usize = 8;
/// Sessions one "sync" may take for a vault too big for a single one.
const MAX_SYNC_ROUNDS: usize = 50;

fn identity_path(app: &AppHandle) -> IpcResult<std::path::PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| internal("could not locate the application data directory"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|_| internal("could not create the application data directory"))?;
    Ok(dir.join("device_identity.json"))
}

fn load_identity(app: &AppHandle) -> IpcResult<DeviceIdentity> {
    let path = identity_path(app)?;
    Ok(DeviceIdentity::load_or_create(&path)?)
}

/// The numeric id this installation stamps its own writes with, for HLC
/// tie-breaking (`storage::Hlc::device_id_from_fingerprint_bytes`, derived
/// from the same certificate fingerprint sync already uses to identify this
/// device to peers). Called once, right after every unlock -- see
/// `ipc::vault_create`/`vault_unlock`/`vault_unlock_with_platform` -- so a
/// vault that has never synced still gets a real, stable, non-zero device id
/// rather than defaulting to the same id every install would otherwise share.
pub(crate) fn local_device_id(app: &AppHandle) -> IpcResult<u64> {
    let identity = load_identity(app)?;
    Ok(envryn_core::storage::Hlc::device_id_from_fingerprint_bytes(
        identity.fingerprint().as_bytes(),
    ))
}

/// Best-effort local LAN address, via the classic zero-traffic trick: a UDP
/// "connect" only asks the OS to pick a route and does not send a packet, so
/// this learns the interface address the OS would use without depending on
/// any particular network being reachable.
fn local_ip() -> IpcResult<std::net::IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0")
        .map_err(|_| internal("could not determine this device's LAN address"))?;
    socket
        .connect("192.168.1.1:80")
        .map_err(|_| internal("could not determine this device's LAN address"))?;
    socket
        .local_addr()
        .map(|a| a.ip())
        .map_err(|_| internal("could not determine this device's LAN address"))
}

fn trusted_fingerprint_set(state: &VaultState) -> IpcResult<TrustedFingerprints> {
    let raw = state.with(|v| v.trusted_fingerprints())?;
    let fingerprints = raw
        .into_iter()
        .filter_map(|bytes| <[u8; 32]>::try_from(bytes).ok())
        .map(Fingerprint::from_bytes)
        .collect::<Vec<_>>();
    Ok(TrustedFingerprints::new(fingerprints))
}

// --- device identity ---------------------------------------------------------

#[derive(Serialize, ts_rs::TS)]
#[ts(export)]
pub struct OwnIdentity {
    pub device_id: String,
    pub fingerprint_display: String,
    pub fingerprint_hex: String,
}

#[tauri::command(async)]
pub fn device_identity(app: AppHandle) -> IpcResult<OwnIdentity> {
    let identity = load_identity(&app)?;
    Ok(OwnIdentity {
        device_id: identity.device_id.clone(),
        fingerprint_display: identity.fingerprint().to_display_string(),
        fingerprint_hex: identity.fingerprint().to_hex(),
    })
}

// --- trusted devices ----------------------------------------------------------

#[tauri::command(async)]
pub fn trusted_device_list(state: State<'_, VaultState>) -> IpcResult<Vec<TrustedDevice>> {
    state.with(|v| v.list_trusted_devices())
}

#[tauri::command(async)]
pub fn trusted_device_rename(
    state: State<'_, VaultState>,
    device_id: String,
    name: String,
) -> IpcResult<TrustedDevice> {
    if name.trim().is_empty() {
        return Err(invalid("Give the device a name."));
    }
    state.with(|v| v.rename_trusted_device(&device_id, name.trim()))
}

#[tauri::command(async)]
pub fn trusted_device_revoke(state: State<'_, VaultState>, device_id: String) -> IpcResult<()> {
    state.with(|v| v.revoke_trusted_device(&device_id))
}

// --- discovery -----------------------------------------------------------------

#[derive(Serialize, ts_rs::TS)]
// The Rust name carries a "Dto" suffix that has no reason to leak into the
// generated contract; the frontend already calls this DiscoveredPeer.
#[ts(export, rename = "DiscoveredPeer")]
pub struct DiscoveredPeerDto {
    pub device_id: String,
    pub fingerprint_hex: String,
    pub addresses: Vec<String>,
    pub port: u16,
}

/// Browse the LAN for other Envryn instances currently listening (i.e. that
/// have called `sync_listen_start`). Does not itself imply trust -- see the
/// module doc on `envryn_core::sync::discovery`.
#[tauri::command]
pub async fn discovery_browse(app: AppHandle) -> IpcResult<Vec<DiscoveredPeerDto>> {
    tauri::async_runtime::spawn_blocking(move || {
        let identity = load_identity(&app)?;
        let discovery = Discovery::new().map_err(IpcError::from)?;
        let peers = discovery
            .browse(DISCOVERY_BROWSE_TIMEOUT)
            .map_err(IpcError::from)?;
        Ok(peers
            .into_iter()
            .filter(|p| p.device_id != identity.device_id)
            .map(|p| DiscoveredPeerDto {
                device_id: p.device_id,
                fingerprint_hex: p.fingerprint.to_hex(),
                addresses: p
                    .addresses
                    .iter()
                    .map(std::net::IpAddr::to_string)
                    .collect(),
                port: p.port,
            })
            .collect())
    })
    .await
    .map_err(|_| internal("discovery task failed"))?
}

// --- manual sync ---------------------------------------------------------------

#[derive(Default, Serialize, ts_rs::TS)]
#[ts(export)]
pub struct SyncSummary {
    /// Records this device received and applied.
    pub records_applied: usize,
    /// Records this device sent because the peer was missing them. Reported
    /// separately so a device that pushed changes does not say "0 updated".
    pub records_sent: usize,
    /// Genuine concurrent edits detected during this sync (INV-109) -- the
    /// losing side of each was preserved, not discarded, but the frontend
    /// should surface a non-zero count rather than let it pass silently.
    pub conflicts: usize,
    /// Records the other device sent that this version cannot store, because a
    /// newer version of Envryn wrote them.
    pub records_skipped: usize,
}

/// How long to wait for a TCP connection to one peer address. A reachable
/// device on the same LAN answers in milliseconds; a virtual-switch or
/// link-local address the peer advertised never answers at all, and a long
/// timeout on each of those is what made syncing from a phone to a PC look
/// broken.
const SYNC_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// Connect out to a peer and run one sync session as the TLS client. The
/// peer must already be listening (its own `sync_listen_start`) and must
/// trust this device's fingerprint, and this device must trust the peer's --
/// the mutual-TLS handshake enforces both directions before any record
/// moves (INV-104).
///
/// `addresses` is everything the peer advertised. They are tried in the
/// order [`order_peer_addresses`] ranks them -- this device's own subnet
/// first -- and the first one that accepts a TCP connection is used. A
/// failure after connecting (a rejected handshake) is returned as is rather
/// than retried on another address: that device was reached and said no.
#[tauri::command]
pub async fn sync_peer(
    app: AppHandle,
    state: State<'_, VaultState>,
    addresses: Vec<String>,
    port: u16,
) -> IpcResult<SyncSummary> {
    let identity = load_identity(&app)?;
    let trusted = trusted_fingerprint_set(&state)?;
    let path = vault_path(&app)?;
    let parsed: Vec<std::net::IpAddr> = addresses
        .iter()
        .filter_map(|address| address.trim().parse().ok())
        .collect();
    if parsed.is_empty() {
        return Err(invalid("That device did not share a usable address."));
    }
    let ordered = order_peer_addresses(&parsed, local_ip().ok());

    let task_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client_conf = Arc::new(client_config(&identity, trusted).map_err(IpcError::from)?);
        let store = Store::open(&path).map_err(IpcError::from)?;
        let mut total = SyncSummary::default();
        for _ in 0..MAX_SYNC_ROUNDS {
            let (result, peer) = match sync_once(&ordered, port, client_conf.clone(), &store) {
                Ok(round) => round,
                Err(error) => {
                    // Earlier rounds are already saved and must show up.
                    after_sync(&task_app, total.records_applied > 0, None);
                    return Err(error);
                }
            };
            total.records_applied += result.applied;
            total.records_sent += result.sent;
            total.conflicts += result.conflicts;
            // Offered again every round, so the last count is the count.
            total.records_skipped = result.skipped;
            let moved = result.applied + result.sent > 0;
            if !(result.incomplete && moved) {
                after_sync(&task_app, total.records_applied > 0, peer);
                break;
            }
        }
        Ok(total)
    })
    .await
    .map_err(|_| internal("sync task failed"))?
}

/// Connect to the first address that answers and run one session.
fn sync_once(
    addresses: &[std::net::IpAddr],
    port: u16,
    client_conf: Arc<rustls::ClientConfig>,
    store: &Store,
) -> IpcResult<(SyncSessionResult, Option<Fingerprint>)> {
    let mut stream = addresses
        .iter()
        .find_map(|ip| {
            TcpStream::connect_timeout(&SocketAddr::new(*ip, port), SYNC_CONNECT_TIMEOUT).ok()
        })
        .ok_or_else(|| internal("Could not reach that device."))?;
    set_timeouts(&stream, SYNC_IO_TIMEOUT)
        .map_err(|_| internal("could not prepare the connection"))?;
    let mut conn = rustls::ClientConnection::new(client_conf, placeholder_server_name())
        .map_err(|_| internal("could not start the TLS session"))?;
    let result = {
        let mut tls = rustls::Stream::new(&mut conn, &mut stream);
        run_sync_session(&mut tls, store, SyncRole::Client).map_err(IpcError::from)?
    };
    Ok((result, peer_fingerprint(conn.peer_certificates())))
}

fn set_timeouts(stream: &TcpStream, timeout: Duration) -> std::io::Result<()> {
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))
}

fn peer_fingerprint(
    certificates: Option<&[rustls::pki_types::CertificateDer<'_>]>,
) -> Option<Fingerprint> {
    certificates?.first().and_then(certificate_fingerprint)
}

/// Bring the open vault and the UI up to date after a sync.
///
/// The sync wrote reconciled rows through its own `Store` connection, not
/// through the unlocked `Vault`, whose in-memory index still predates them.
/// Without a reload this device keeps showing its pre-sync list even though the
/// database is up to date. See `Vault::reload_index`.
fn after_sync(app: &AppHandle, records_changed: bool, peer: Option<Fingerprint>) {
    let Some(vault_state) = app.try_state::<VaultState>() else {
        return;
    };
    if let Some(peer) = peer {
        let _ = vault_state.with(|v| v.mark_device_synced(peer.as_bytes()));
    }
    if records_changed {
        let _ = vault_state.with(|v| v.reload_index());
        notify_records_changed(app);
    }
}

/// Tell the frontend that records changed underneath it (a sync applied new or
/// updated secrets), so it refetches instead of showing a stale list. The
/// vault stays unaffected if no window is listening.
fn notify_records_changed(app: &AppHandle) {
    let _ = app.emit("vault://records-changed", ());
}

/// Handle to a running `sync_listen_start` background thread, so
/// `sync_listen_stop` can signal it and repeated starts can be idempotent.
/// Idempotence matters because React may mount an unlocked-vault layout more
/// than once during development and route transitions must not tear down a
/// listener that a newer mount has already replaced.
struct SyncListenerHandle {
    running: Arc<AtomicBool>,
    port: u16,
}

#[derive(Default)]
pub struct SyncListenState(Mutex<Option<SyncListenerHandle>>);

#[tauri::command(async)]
pub fn sync_listen_start(
    app: AppHandle,
    listen_state: State<'_, SyncListenState>,
    vault_state: State<'_, VaultState>,
) -> IpcResult<u16> {
    // Fails closed if locked -- there is nothing to serve, and starting
    // anyway would mean the accept loop's first real check happens per
    // connection instead of here where the caller can see the error.
    vault_state.with(|_| Ok(()))?;

    let mut guard = listen_state
        .0
        .lock()
        .map_err(|_| internal("sync listener state unavailable"))?;
    // A handle whose thread has already decided to stop is no listener.
    if let Some(handle) = guard.as_ref() {
        if handle.running.load(Ordering::SeqCst) {
            return Ok(handle.port);
        }
    }

    // Everything that can fail happens before the handle is stored, so a
    // failed start never leaves one behind for a port nobody is serving.
    let path = vault_path(&app)?;
    let identity = load_identity(&app)?;
    let listener = TcpListener::bind("0.0.0.0:0")
        .map_err(|_| internal("could not open a port to listen on"))?;
    let port = listener
        .local_addr()
        .map_err(|_| internal("could not determine the listener's port"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|_| internal("could not prepare the listener"))?;

    let running = Arc::new(AtomicBool::new(true));
    *guard = Some(SyncListenerHandle {
        running: running.clone(),
        port,
    });
    drop(guard);

    std::thread::spawn(move || {
        serve_syncs(&app, &listener, &identity, port, &path, &running);
        // However serving ended, retire the handle first, so a start that
        // arrives now opens a new listener instead of reusing this one.
        running.store(false, Ordering::SeqCst);
        if let Some(state) = app.try_state::<SyncListenState>() {
            if let Ok(mut guard) = state.0.lock() {
                // Do not let an older, stopping thread erase a newer listener
                // installed after a stop/start transition.
                if guard
                    .as_ref()
                    .is_some_and(|handle| Arc::ptr_eq(&handle.running, &running))
                {
                    *guard = None;
                }
            }
        }
    });

    Ok(port)
}

#[tauri::command]
pub fn sync_listen_stop(listen_state: State<'_, SyncListenState>) -> IpcResult<()> {
    let mut guard = listen_state
        .0
        .lock()
        .map_err(|_| internal("sync listener state unavailable"))?;
    if let Some(handle) = guard.take() {
        handle.running.store(false, Ordering::SeqCst);
    }
    Ok(())
}

/// Counts one inbound session for as long as it lives.
struct InboundSlot(Arc<AtomicUsize>);

impl InboundSlot {
    fn claim(active: &Arc<AtomicUsize>) -> Option<Self> {
        let slot = Self(active.clone());
        // On the refusal path, dropping `slot` gives the count back.
        (active.fetch_add(1, Ordering::SeqCst) < MAX_INBOUND_SYNCS).then_some(slot)
    }
}

impl Drop for InboundSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Advertise this device and serve incoming syncs until told to stop or the
/// vault locks. `listener` must already be non-blocking.
fn serve_syncs(
    app: &AppHandle,
    listener: &TcpListener,
    identity: &DeviceIdentity,
    port: u16,
    vault_db_path: &std::path::Path,
    running: &AtomicBool,
) {
    let Ok(mut discovery) = Discovery::new() else {
        return;
    };
    if discovery.advertise(identity, port).is_err() {
        return;
    }
    let active = Arc::new(AtomicUsize::new(0));

    while running.load(Ordering::SeqCst) {
        let unlocked = app
            .try_state::<VaultState>()
            .is_some_and(|state| state.is_unlocked());
        if !unlocked {
            break;
        }

        match listener.accept() {
            Ok((stream, _addr)) => {
                let Some(slot) = InboundSlot::claim(&active) else {
                    continue;
                };
                // On Windows an accepted socket inherits non-blocking mode,
                // which would fail the session at its first read.
                if stream.set_nonblocking(false).is_err()
                    || set_timeouts(&stream, SYNC_IO_TIMEOUT).is_err()
                {
                    continue;
                }
                let trusted = app
                    .try_state::<VaultState>()
                    .and_then(|s| trusted_fingerprint_set(&s).ok());
                let Some(trusted) = trusted else { continue };
                let Ok(server_conf) = server_config(identity, trusted) else {
                    continue;
                };
                let vault_db_path = vault_db_path.to_path_buf();
                let app_for_conn = app.clone();
                std::thread::spawn(move || {
                    let _slot = slot;
                    let _ =
                        handle_incoming_sync(&app_for_conn, stream, server_conf, &vault_db_path);
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
            }
            // One client giving up before it was accepted says nothing about
            // the next one. The pause keeps a lasting error from spinning.
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    }

    let _ = discovery.stop_advertising();
}

fn handle_incoming_sync(
    app: &AppHandle,
    stream: TcpStream,
    server_conf: rustls::ServerConfig,
    vault_db_path: &std::path::Path,
) -> Result<(), Error> {
    let mut conn = rustls::ServerConnection::new(Arc::new(server_conf))
        .map_err(|_| Error::Internal("could not start the TLS session"))?;
    let mut stream = stream;
    let result = {
        let mut tls = rustls::Stream::new(&mut conn, &mut stream);
        let store = Store::open(vault_db_path)?;
        run_sync_session(&mut tls, &store, SyncRole::Server)?
    };

    // A device receiving a push is passive -- there is no `sync_now` return
    // value for the UI to react to here -- so this is the only place that can
    // prod the window after an inbound sync.
    after_sync(
        app,
        result.applied > 0,
        peer_fingerprint(conn.peer_certificates()),
    );
    Ok(())
}

// --- pairing ---------------------------------------------------------------

enum PairingCommand {
    Confirm(Zeroizing<String>),
    Cancel,
}

#[derive(Default)]
pub struct PairingState(Mutex<Option<mpsc::Sender<PairingCommand>>>);

#[derive(Serialize, ts_rs::TS)]
#[ts(export)]
pub struct PairingHostStarted {
    pub address: String,
    pub port: u16,
    pub code: String,
    pub device_id: String,
    pub fingerprint_display: String,
}

#[derive(Clone, Serialize, ts_rs::TS)]
#[ts(export, rename = "PairingSasReady")]
struct SasReadyEvent {
    sas: String,
    peer_device_id: String,
    peer_fingerprint_display: String,
}

#[derive(Clone, Serialize, ts_rs::TS)]
#[ts(export, rename = "PairingFailed")]
struct PairingFailedEvent {
    message: String,
}

#[derive(Clone, Serialize, ts_rs::TS)]
#[ts(export, rename = "PairingComplete")]
struct PairingCompleteEvent {
    peer_device_id: String,
}

fn random_pairing_code() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000u32))
}

/// Begin hosting a pairing session: bind a listener, hand back the address and
/// a fresh code for the UI to display, and wait for a peer in the background.
///
/// Always with a code. The key agreement then depends on it, so someone in the
/// middle of the connection gets one guess. Without one, they could search for
/// keys whose six-digit verification codes happen to match on both sides.
#[tauri::command(async)]
pub fn pairing_host_start(
    app: AppHandle,
    pairing_state: State<'_, PairingState>,
) -> IpcResult<PairingHostStarted> {
    let mut guard = pairing_state
        .0
        .lock()
        .map_err(|_| internal("pairing state unavailable"))?;
    if guard.is_some() {
        return Err(invalid("A pairing session is already in progress."));
    }

    let identity = load_identity(&app)?;
    let listener = TcpListener::bind("0.0.0.0:0")
        .map_err(|_| internal("could not open a port for pairing"))?;
    let port = listener
        .local_addr()
        .map_err(|_| internal("could not determine the pairing port"))?
        .port();
    let ip = local_ip()?;
    let code = random_pairing_code();

    let (tx, rx) = mpsc::channel();
    *guard = Some(tx);
    drop(guard);

    let response = PairingHostStarted {
        address: ip.to_string(),
        port,
        code: code.clone(),
        device_id: identity.device_id.clone(),
        fingerprint_display: identity.fingerprint().to_display_string(),
    };

    std::thread::spawn(move || {
        run_pairing_host(app, listener, identity, &code, rx);
    });

    Ok(response)
}

/// Join a pairing session hosted by another device.
#[tauri::command(async)]
pub fn pairing_join_start(
    app: AppHandle,
    pairing_state: State<'_, PairingState>,
    address: String,
    port: u16,
    code: String,
) -> IpcResult<()> {
    let code = code.trim().to_string();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Err(invalid(
            "Enter the 6-digit pairing code shown on the other device.",
        ));
    }
    let ip: std::net::IpAddr = address
        .trim()
        .parse()
        .map_err(|_| invalid("Not a valid device address."))?;

    let vault_db_path = vault_path(&app)?;
    if Vault::exists_at(&vault_db_path) {
        return Err(invalid(
            "This device already has a vault. Pairing to receive a shared vault is only supported on a device that doesn't have one yet.",
        ));
    }

    let identity = load_identity(&app)?;
    // Connect before taking the pairing lock: this can take the full timeout,
    // and cancelling needs that lock.
    let stream = TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_secs(15))
        .map_err(|_| invalid("Could not reach that device. Check the address and try again."))?;

    let mut guard = pairing_state
        .0
        .lock()
        .map_err(|_| internal("pairing state unavailable"))?;
    if guard.is_some() {
        return Err(invalid("A pairing session is already in progress."));
    }
    let (tx, rx) = mpsc::channel();
    *guard = Some(tx);
    drop(guard);

    std::thread::spawn(move || {
        run_pairing_join(app, stream, identity, &code, vault_db_path, rx);
    });

    Ok(())
}

/// The human confirmed the SAS matches on both devices. `secret` is the
/// current master password on the host, or the new master password to
/// protect the freshly created vault on the joiner -- this command doesn't
/// know which role is waiting; the background thread does.
#[tauri::command]
pub fn pairing_confirm(pairing_state: State<'_, PairingState>, secret: String) -> IpcResult<()> {
    let secret = Zeroizing::new(secret);
    // The session's own thread clears the state when it picks this up. Taking
    // the sender here would let a second session start in between, and the
    // first would then clear the second's state.
    let guard = pairing_state
        .0
        .lock()
        .map_err(|_| internal("pairing state unavailable"))?;
    let sender = guard
        .as_ref()
        .ok_or_else(|| invalid("No pairing session in progress."))?;
    let _ = sender.send(PairingCommand::Confirm(secret));
    Ok(())
}

#[tauri::command]
pub fn pairing_cancel(pairing_state: State<'_, PairingState>) -> IpcResult<()> {
    let mut guard = pairing_state
        .0
        .lock()
        .map_err(|_| internal("pairing state unavailable"))?;
    if let Some(sender) = guard.take() {
        let _ = sender.send(PairingCommand::Cancel);
    }
    Ok(())
}

/// Accept exactly one incoming connection within [`PAIRING_CONNECT_TIMEOUT`],
/// polling non-blockingly so an early `pairing_cancel` (sent before a peer
/// even connects) can interrupt the wait -- `TcpListener::accept` has no
/// portable timeout in `std`, so this is the same poll-with-deadline shape
/// `sync::discovery`'s browse uses.
fn accept_with_deadline(
    listener: &TcpListener,
    deadline: Instant,
    rx: &mpsc::Receiver<PairingCommand>,
) -> Option<TcpStream> {
    let _ = listener.set_nonblocking(true);
    loop {
        if rx.try_recv().is_ok() {
            return None;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                return Some(stream);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(_) => return None,
        }
    }
}

fn clear_pairing_state(app: &AppHandle) {
    if let Some(state) = app.try_state::<PairingState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
    }
}

fn emit_failed(app: &AppHandle, message: &str) {
    let _ = app.emit(
        "pairing://failed",
        PairingFailedEvent {
            message: message.to_string(),
        },
    );
}

fn run_pairing_host(
    app: AppHandle,
    listener: TcpListener,
    identity: DeviceIdentity,
    code: &str,
    rx: mpsc::Receiver<PairingCommand>,
) {
    let deadline = Instant::now() + PAIRING_CONNECT_TIMEOUT;
    let mut failed_handshakes = 0;
    let (mut stream, session, peer) = loop {
        let Some(mut stream) = accept_with_deadline(&listener, deadline, &rx) else {
            emit_failed(&app, "Pairing timed out or was cancelled.");
            clear_pairing_state(&app);
            return;
        };
        let handshake = set_timeouts(&stream, PAIRING_HANDSHAKE_TIMEOUT)
            .map_err(|_| Error::Internal("could not prepare the connection"))
            .and_then(|()| {
                handshake::run_manual_pairing(
                    &mut stream,
                    code,
                    &identity.device_id,
                    identity.fingerprint(),
                )
            });
        if let Ok((session, peer)) = handshake {
            break (stream, session, peer);
        }
        failed_handshakes += 1;
        if failed_handshakes >= PAIRING_MAX_FAILED_HANDSHAKES {
            emit_failed(
                &app,
                "Could not complete the key exchange with that device.",
            );
            clear_pairing_state(&app);
            return;
        }
    };
    let Ok(sas) = session.sas() else {
        emit_failed(&app, "Could not compute the verification code.");
        clear_pairing_state(&app);
        return;
    };

    let _ = app.emit(
        "pairing://sas-ready",
        SasReadyEvent {
            sas,
            peer_device_id: peer.device_id.clone(),
            peer_fingerprint_display: peer.fingerprint.to_display_string(),
        },
    );

    let command = rx.recv_timeout(PAIRING_CONFIRM_TIMEOUT);
    clear_pairing_state(&app);
    let Ok(PairingCommand::Confirm(password)) = command else {
        emit_failed(&app, "Pairing was cancelled.");
        return;
    };

    let Some(vault_state) = app.try_state::<VaultState>() else {
        emit_failed(&app, "The vault is unavailable.");
        return;
    };
    // Before the key leaves this device, not after.
    if let Err(error) =
        vault_state.with(|v| v.check_trusted_device(&peer.device_id, peer.fingerprint.as_bytes()))
    {
        emit_failed(&app, &error.message);
        return;
    }
    let vmk = match vault_state.with(|v| v.export_vmk_for_pairing(&password)) {
        Ok(vmk) => vmk,
        Err(error) => {
            emit_failed(
                &app,
                if error.code == "locked" {
                    "The vault locked before pairing finished. Unlock it and try again."
                } else {
                    "That password was not correct."
                },
            );
            return;
        }
    };

    let Ok(sealed) = seal_vmk(&session, &vmk) else {
        emit_failed(&app, "Could not prepare the vault key for transfer.");
        return;
    };
    if handshake::send_sealed_vmk(&mut stream, &sealed).is_err() {
        emit_failed(&app, "The connection to the other device was lost.");
        return;
    }

    let device_id = peer.device_id.clone();
    let added = vault_state.with(|v| {
        v.add_trusted_device(
            &peer.device_id,
            peer.fingerprint.as_bytes(),
            &peer.device_id,
        )
    });
    if added.is_err() {
        emit_failed(&app, "Paired, but could not record the trusted device.");
        return;
    }

    let _ = app.emit(
        "pairing://complete",
        PairingCompleteEvent {
            peer_device_id: device_id,
        },
    );
}

fn run_pairing_join(
    app: AppHandle,
    mut stream: TcpStream,
    identity: DeviceIdentity,
    code: &str,
    vault_db_path: std::path::PathBuf,
    rx: mpsc::Receiver<PairingCommand>,
) {
    let handshake_result = set_timeouts(&stream, PAIRING_HANDSHAKE_TIMEOUT)
        .map_err(|_| Error::Internal("could not prepare the connection"))
        .and_then(|()| {
            handshake::run_manual_pairing(
                &mut stream,
                code,
                &identity.device_id,
                identity.fingerprint(),
            )
        });
    let Ok((session, peer)) = handshake_result else {
        emit_failed(
            &app,
            "Could not complete the key exchange with that device.",
        );
        clear_pairing_state(&app);
        return;
    };
    let Ok(sas) = session.sas() else {
        emit_failed(&app, "Could not compute the verification code.");
        clear_pairing_state(&app);
        return;
    };

    let _ = app.emit(
        "pairing://sas-ready",
        SasReadyEvent {
            sas,
            peer_device_id: peer.device_id.clone(),
            peer_fingerprint_display: peer.fingerprint.to_display_string(),
        },
    );

    let command = rx.recv_timeout(PAIRING_CONFIRM_TIMEOUT);
    clear_pairing_state(&app);
    let Ok(PairingCommand::Confirm(new_master_password)) = command else {
        emit_failed(&app, "Pairing was cancelled.");
        return;
    };
    if new_master_password.len() < 8 {
        emit_failed(
            &app,
            "Your new master password must be at least 8 characters.",
        );
        return;
    }

    let _ = set_timeouts(&stream, PAIRING_KEY_TIMEOUT);
    let Ok(sealed) = handshake::receive_sealed_vmk(&mut stream) else {
        emit_failed(&app, "The connection to the other device was lost.");
        return;
    };
    let Ok(vmk) = open_vmk(&session, &sealed) else {
        emit_failed(&app, "The vault key could not be verified.");
        return;
    };

    let params = kdf::calibrate(700);
    let mut vault = match Vault::create_with_vmk(&vault_db_path, &new_master_password, params, vmk)
    {
        Ok(v) => v,
        Err(_) => {
            emit_failed(&app, "Could not create the vault on this device.");
            return;
        }
    };

    let ready = vault
        .add_trusted_device(
            &peer.device_id,
            peer.fingerprint.as_bytes(),
            &peer.device_id,
        )
        .and_then(|_| assign_device_id(&app, &mut vault));
    if ready.is_err() {
        // Remove the empty vault just created. Left behind, it would refuse
        // every further attempt to join.
        drop(vault);
        remove_vault_files(&vault_db_path);
        emit_failed(&app, "Could not finish setting up this device. Try again.");
        return;
    }

    let device_id = peer.device_id.clone();
    let Some(vault_state) = app.try_state::<VaultState>() else {
        emit_failed(&app, "The vault could not be installed.");
        return;
    };
    if vault_state.install(vault).is_err() {
        emit_failed(&app, "The vault could not be installed.");
        return;
    }

    let _ = app.emit(
        "pairing://complete",
        PairingCompleteEvent {
            peer_device_id: device_id,
        },
    );
}
