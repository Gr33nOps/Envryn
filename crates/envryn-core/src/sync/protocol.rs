//! The sync wire protocol: manifest exchange, then only the records each
//! side is actually behind on.
//!
//! Deliberately generic over `Read + Write` rather than tied to a specific
//! async runtime -- the same logic runs over the blocking `rustls::Stream`
//! used in `sync::transport`'s tests and over a real TLS connection accepted
//! on a background thread in the Tauri shell. Messages are length-prefixed
//! JSON: simple to reason about, and sync payloads are small enough
//! (metadata plus already-compact sealed blobs) that JSON's overhead is not
//! worth trading away the readability during development.
//!
//! Records travel still encrypted -- this module never holds a key, matching
//! [`crate::storage`]'s own rule (`docs/CRYPTOGRAPHY.md` section 3: "records
//! travel still encrypted during sync"). Reconciliation decides *which* rows
//! to move by comparing HLCs; it never decrypts anything to make that
//! decision.

use std::io::{Read, Write};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::model::SecretId;
use crate::storage::{
    Hlc, ManifestEntry, Store, StoredRecord, SyncOutcome, VersionVector, RECORD_VERSION,
};

pub(crate) const MAX_MESSAGE_LEN: u32 = 64 * 1024 * 1024; // generous; a hostile peer sending more is refused, not allocated for

/// Stop adding records to one message past this many encoded bytes. The peer
/// asks again for whatever was left out on its next sync, so a vault too big
/// for one message arrives over several instead of never.
const RECORDS_BUDGET: usize = 24 * 1024 * 1024;

/// Upper bound on the JSON size of a byte array, per byte: three digits and a
/// comma.
const JSON_BYTES_PER_BYTE: usize = 4;

#[derive(Serialize, Deserialize)]
struct WireManifestEntry {
    id: String,
    wall_ms: i64,
    counter: u32,
    device_id: u64,
    /// JSON-encoded `VersionVector` -- carried so `ids_to_request` can detect
    /// "might be a conflict, request it" rather than the coarse (and, for a
    /// genuine fork, wrong -- see `ManifestEntry`'s doc comment)
    /// scalar-`Hlc`-only comparison this replaced.
    version_vector: String,
    deleted: bool,
}

impl From<&ManifestEntry> for WireManifestEntry {
    fn from(e: &ManifestEntry) -> Self {
        Self {
            id: e.id.to_string(),
            wall_ms: e.hlc.wall_ms,
            counter: e.hlc.counter,
            device_id: e.hlc.device_id,
            version_vector: e.version_vector.to_json(),
            deleted: e.deleted,
        }
    }
}

impl TryFrom<WireManifestEntry> for ManifestEntry {
    type Error = Error;
    fn try_from(w: WireManifestEntry) -> Result<Self> {
        Ok(Self {
            id: SecretId::parse(&w.id)?,
            hlc: Hlc {
                wall_ms: w.wall_ms,
                counter: w.counter,
                device_id: w.device_id,
            },
            version_vector: VersionVector::from_json(&w.version_vector),
            deleted: w.deleted,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct WireRecord {
    id: String,
    record_version: i64,
    sealed: Vec<u8>,
    fingerprint: Option<Vec<u8>>,
    created_ms: i64,
    wall_ms: i64,
    counter: u32,
    device_id: u64,
    deleted: bool,
    version_vector: String,
}

impl TryFrom<&StoredRecord> for WireRecord {
    type Error = Error;
    fn try_from(r: &StoredRecord) -> Result<Self> {
        Ok(Self {
            id: r.id.to_string(),
            record_version: r.record_version,
            sealed: r.sealed.clone(),
            fingerprint: r.fingerprint.map(|f| f.as_bytes().to_vec()),
            created_ms: r.created_ms,
            wall_ms: r.hlc.wall_ms,
            counter: r.hlc.counter,
            device_id: r.hlc.device_id,
            deleted: r.deleted,
            version_vector: r.version_vector.to_json(),
        })
    }
}

impl TryFrom<WireRecord> for StoredRecord {
    type Error = Error;
    fn try_from(w: WireRecord) -> Result<Self> {
        let fingerprint = match w.fingerprint {
            Some(bytes) => Some(crate::crypto::fingerprint::Fingerprint::from_slice(&bytes)?),
            None => None,
        };
        Ok(Self {
            id: SecretId::parse(&w.id)?,
            record_version: w.record_version,
            sealed: w.sealed,
            fingerprint,
            created_ms: w.created_ms,
            hlc: Hlc {
                wall_ms: w.wall_ms,
                counter: w.counter,
                device_id: w.device_id,
            },
            deleted: w.deleted,
            version_vector: VersionVector::from_json(&w.version_vector),
        })
    }
}

#[derive(Serialize, Deserialize)]
struct ManifestMessage {
    entries: Vec<WireManifestEntry>,
}

#[derive(Serialize, Deserialize)]
struct RequestMessage {
    ids: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct RecordsMessage {
    records: Vec<WireRecord>,
}

pub(crate) fn write_json<W: Write, T: Serialize>(stream: &mut W, value: &T) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    let len = u32::try_from(bytes.len())
        .ok()
        // The peer refuses anything longer; say so here instead of sending it.
        .filter(|len| *len <= MAX_MESSAGE_LEN)
        .ok_or(Error::Internal("sync message too large"))?;
    stream
        .write_all(&len.to_le_bytes())
        .and_then(|()| stream.write_all(&bytes))
        .map_err(|_| Error::Internal("sync connection failed"))
}

pub(crate) fn read_json<R: Read, T: for<'de> Deserialize<'de>>(stream: &mut R) -> Result<T> {
    read_json_limited(stream, MAX_MESSAGE_LEN)
}

pub(crate) fn read_json_limited<R: Read, T: for<'de> Deserialize<'de>>(
    stream: &mut R,
    max_len: u32,
) -> Result<T> {
    let mut len_bytes = [0u8; 4];
    stream
        .read_exact(&mut len_bytes)
        .map_err(|_| Error::Internal("sync connection failed"))?;
    let len = u32::from_le_bytes(len_bytes);
    if len > max_len {
        return Err(Error::Internal("peer sent an oversized sync message"));
    }
    // Grows as data arrives rather than trusting the claimed length up front.
    let mut buf = Vec::new();
    let read = stream
        .take(u64::from(len))
        .read_to_end(&mut buf)
        .map_err(|_| Error::Internal("sync connection failed"))?;
    if read != len as usize {
        return Err(Error::Internal("sync connection failed"));
    }
    serde_json::from_slice(&buf).map_err(|_| Error::Internal("malformed sync message"))
}

/// Given the local manifest and a peer's manifest, decide which ids the peer
/// should send *to us* -- pure function, no I/O, fully testable without a
/// network. We request an id if we do not have it at all, or if our vector
/// does not already dominate the peer's (i.e. the peer might know something
/// we don't -- either because they are ahead, or because of a genuine
/// concurrent edit). A scalar-`Hlc`-only comparison would miss the second
/// case: a concurrent edit can have an *older* wall clock than our own and
/// still carry information `upsert_from_sync` needs to see to detect the
/// conflict (INV-109) -- if we never request it, the conflict is invisible,
/// not merely unresolved.
pub fn ids_to_request(local: &[ManifestEntry], remote: &[ManifestEntry]) -> Vec<SecretId> {
    use std::collections::HashMap;
    let local_by_id: HashMap<SecretId, &crate::storage::VersionVector> =
        local.iter().map(|e| (e.id, &e.version_vector)).collect();

    remote
        .iter()
        .filter(|r| {
            local_by_id
                .get(&r.id)
                .is_none_or(|local_vector| !local_vector.dominates(&r.version_vector))
        })
        .map(|r| r.id)
        .collect()
}

/// The result of one sync exchange: how many incoming records were applied
/// (fast-forwarded or newly inserted), and how many turned out to be genuine
/// concurrent edits (INV-109) -- the caller (`src-tauri/src/sync.rs`) surfaces
/// `conflicts` to the user rather than letting it pass silently, since a
/// non-zero count means something needs a look, not just "sync succeeded."
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SyncSessionResult {
    pub applied: usize,
    pub conflicts: usize,
    /// Records this side sent because the peer asked for them. Reported so
    /// the device that pushes changes can say so, instead of "0 updated"
    /// just because it had nothing to receive.
    pub sent: usize,
    /// Records the peer sent that this build cannot store, because a newer
    /// version wrote them or they are malformed. Left alone: they stay on the
    /// peer and are offered again next time.
    pub skipped: usize,
    /// There was more to exchange than fits in one session; run another.
    pub incomplete: bool,
}

/// Which end of the connection this device is. Decides only who speaks first.
///
/// If both ends wrote a whole message before reading, two large vaults would
/// fill both socket buffers and wait on each other forever. The messages and
/// their order in each direction are the same either way, so a peer running an
/// older version that always writes first still understands this one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncRole {
    /// Opened the connection; writes, then reads.
    Client,
    /// Accepted the connection; reads, then writes.
    Server,
}

fn swap_messages<S, T>(stream: &mut S, role: SyncRole, message: &T) -> Result<T>
where
    S: Read + Write,
    T: Serialize + for<'de> Deserialize<'de>,
{
    match role {
        SyncRole::Client => {
            write_json(stream, message)?;
            read_json(stream)
        }
        SyncRole::Server => {
            let theirs = read_json(stream)?;
            write_json(stream, message)?;
            Ok(theirs)
        }
    }
}

/// Whether a received row is one this build can keep. A live row with no
/// content, or one in a newer format, would only sit in the vault unreadable.
fn storable(record: &StoredRecord) -> bool {
    record.record_version <= RECORD_VERSION && (record.deleted || !record.sealed.is_empty())
}

/// Run one sync exchange over an already-authenticated, already-open stream.
/// Both peers run this same function, each acting as both sender and receiver;
/// `role` only settles whose turn it is to write.
pub fn run_sync_session<S: Read + Write>(
    stream: &mut S,
    store: &Store,
    role: SyncRole,
) -> Result<SyncSessionResult> {
    // 1. Exchange manifests.
    let local_manifest = store.list_manifest()?;
    let remote_manifest_wire = swap_messages(
        stream,
        role,
        &ManifestMessage {
            entries: local_manifest.iter().map(WireManifestEntry::from).collect(),
        },
    )?;
    let remote_manifest: Vec<ManifestEntry> = remote_manifest_wire
        .entries
        .into_iter()
        .map(ManifestEntry::try_from)
        .collect::<Result<_>>()?;

    // 2. Figure out what each side needs, and ask for it.
    let we_need = ids_to_request(&local_manifest, &remote_manifest);
    let their_request = swap_messages(
        stream,
        role,
        &RequestMessage {
            ids: we_need.iter().map(ToString::to_string).collect(),
        },
    )?;

    // 3. Swap the records themselves. What goes out is read before anything
    // incoming is applied, so the peer sees this device's own side of any
    // conflict rather than an already-merged one.
    let (to_send, held_back) = collect_records(store, &their_request.ids, RECORDS_BUDGET)?;
    let sent = to_send.len();
    let incoming = swap_messages(stream, role, &RecordsMessage { records: to_send })?;

    // 4. Apply what arrived, all in one transaction.
    let received = incoming.records.len();
    let records: Vec<StoredRecord> = incoming
        .records
        .into_iter()
        .filter_map(|wire| StoredRecord::try_from(wire).ok())
        .filter(storable)
        .collect();
    let mut result = SyncSessionResult {
        sent,
        skipped: received - records.len(),
        incomplete: held_back || received < we_need.len(),
        ..SyncSessionResult::default()
    };
    for outcome in store.upsert_all_from_sync(&records)? {
        result.applied += usize::from(outcome.applied());
        result.conflicts += usize::from(outcome == SyncOutcome::Conflict);
    }
    Ok(result)
}

/// Load the requested records up to `budget` encoded bytes, and whether any
/// were left out because of it. Always at least one, so repeated syncs make
/// progress no matter how large a single record is.
fn collect_records(
    store: &Store,
    ids: &[String],
    budget: usize,
) -> Result<(Vec<WireRecord>, bool)> {
    let mut out = Vec::new();
    let mut size = 0usize;
    for id in ids {
        let Ok(id) = SecretId::parse(id) else {
            continue;
        };
        let Some(record) = store.get_including_deleted(id)? else {
            continue;
        };
        size = size.saturating_add(record.sealed.len().saturating_mul(JSON_BYTES_PER_BYTE));
        if size > budget && !out.is_empty() {
            return Ok((out, true));
        }
        out.push(WireRecord::try_from(&record)?);
    }
    Ok((out, false))
}

/// Fuzzing-only entry point for every inbound JSON frame used by sync. Each
/// attempt includes the real four-byte length prefix and allocation limit.
#[cfg(feature = "fuzzing")]
pub fn fuzz_parse_wire_message(bytes: &[u8]) {
    use std::io::Cursor;

    let _ = read_json::<_, ManifestMessage>(&mut Cursor::new(bytes));
    let _ = read_json::<_, RequestMessage>(&mut Cursor::new(bytes));
    let _ = read_json::<_, RecordsMessage>(&mut Cursor::new(bytes));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Environment, NewSecret, SecretPayload};
    use crate::vault::Vault;
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;
    use zeroize::Zeroizing;

    #[test]
    fn ids_to_request_covers_missing_and_newer_only() {
        let id_a = SecretId::new();
        let id_b = SecretId::new();
        let id_c = SecretId::new();

        let local_a_hlc = Hlc {
            wall_ms: 100,
            counter: 0,
            device_id: 1,
        };
        let local_b_hlc = Hlc {
            wall_ms: 100,
            counter: 0,
            device_id: 1,
        };
        let local = vec![
            ManifestEntry {
                id: id_a,
                hlc: local_a_hlc,
                version_vector: VersionVector::single(local_a_hlc),
                deleted: false,
            },
            ManifestEntry {
                id: id_b,
                hlc: local_b_hlc,
                version_vector: VersionVector::single(local_b_hlc),
                deleted: false,
            },
        ];
        // a: remote's vector dominates local's (it has seen local_a_hlc plus
        // its own newer tick) -> request.
        let remote_a_hlc = Hlc {
            wall_ms: 200,
            counter: 0,
            device_id: 2,
        };
        // b: remote's vector is dominated by local's (an ancestor) -> do not
        // request.
        let remote_b_hlc = Hlc {
            wall_ms: 50,
            counter: 0,
            device_id: 1,
        };
        let remote = vec![
            ManifestEntry {
                id: id_a,
                hlc: remote_a_hlc,
                version_vector: VersionVector::single(local_a_hlc).advanced_by(remote_a_hlc),
                deleted: false,
            },
            ManifestEntry {
                id: id_b,
                hlc: remote_b_hlc,
                version_vector: VersionVector::single(remote_b_hlc),
                deleted: false,
            },
            // c: we don't have it at all -> request
            ManifestEntry {
                id: id_c,
                hlc: Hlc {
                    wall_ms: 1,
                    counter: 0,
                    device_id: 2,
                },
                version_vector: VersionVector::single(Hlc {
                    wall_ms: 1,
                    counter: 0,
                    device_id: 2,
                }),
                deleted: false,
            },
        ];

        let mut requested = ids_to_request(&local, &remote);
        requested.sort_by_key(ToString::to_string);
        let mut expected = vec![id_a, id_c];
        expected.sort_by_key(ToString::to_string);
        assert_eq!(requested, expected);
    }

    fn pw(s: &str) -> Zeroizing<String> {
        Zeroizing::new(s.to_string())
    }

    /// End-to-end: two real vaults, on two real device identities, connected
    /// over real loopback mutual TLS, reconcile a genuinely divergent state
    /// -- each holds one record the other does not -- into agreement. This
    /// is the two-party stand-in for two physical devices described
    /// throughout `sync::transport`'s tests.
    #[test]
    fn two_vaults_converge_over_real_tls() {
        use crate::sync::identity::DeviceIdentity;
        use crate::sync::transport;

        let dir = tempfile::tempdir().unwrap();
        let id_a = DeviceIdentity::load_or_create(&dir.path().join("id_a.json")).unwrap();
        let id_b = DeviceIdentity::load_or_create(&dir.path().join("id_b.json")).unwrap();

        let trusted_by_a = transport::TrustedFingerprints::new([id_b.fingerprint()]);
        let trusted_by_b = transport::TrustedFingerprints::new([id_a.fingerprint()]);

        let mut vault_a = Vault::create(&dir.path().join("a.db"), &pw("pw-a"), fast_kdf()).unwrap();
        vault_a
            .create_secret(NewSecret {
                name: "ONLY_ON_A".into(),
                project: "P".into(),
                environment: Environment::Production,
                payload: SecretPayload::ApiKey {
                    value: "a-value".into(),
                },
                notes: None,
                tags: vec![],
                provider: None,
                expires_ms: None,
            })
            .unwrap();

        // The step that actually makes two devices "paired": B's vault is
        // created from A's VMK (as if it had just arrived over
        // `pairing::open_vmk`), not a fresh random one. Exercising
        // `export_vmk_for_pairing` -> `create_with_vmk` here proves the real
        // production path, not a shortcut standing in for it.
        let shared_vmk = vault_a.export_vmk_for_pairing(&pw("pw-a")).unwrap();
        let mut vault_b = Vault::create_with_vmk(
            &dir.path().join("b.db"),
            &pw("pw-b"),
            fast_kdf(),
            shared_vmk,
        )
        .unwrap();
        vault_b
            .create_secret(NewSecret {
                name: "ONLY_ON_B".into(),
                project: "P".into(),
                environment: Environment::Production,
                payload: SecretPayload::ApiKey {
                    value: "b-value".into(),
                },
                notes: None,
                tags: vec![],
                provider: None,
                expires_ms: None,
            })
            .unwrap();

        let store_a = crate::storage::Store::open(&dir.path().join("a.db")).unwrap();
        let store_b = crate::storage::Store::open(&dir.path().join("b.db")).unwrap();

        let server_conf = Arc::new(transport::server_config(&id_a, trusted_by_a).unwrap());
        let client_conf = Arc::new(transport::client_config(&id_b, trusted_by_b).unwrap());

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let server_thread = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut conn = rustls::ServerConnection::new(server_conf).unwrap();
            let mut stream = stream;
            let mut tls = rustls::Stream::new(&mut conn, &mut stream);
            run_sync_session(&mut tls, &store_a, SyncRole::Server).unwrap()
        });

        let stream = TcpStream::connect(addr).unwrap();
        let mut conn =
            rustls::ClientConnection::new(client_conf, transport::placeholder_server_name())
                .unwrap();
        let mut stream = stream;
        let mut tls = rustls::Stream::new(&mut conn, &mut stream);
        let applied_by_b = run_sync_session(&mut tls, &store_b, SyncRole::Client).unwrap();
        let applied_by_a = server_thread.join().unwrap();

        assert_eq!(
            applied_by_a.applied, 1,
            "A should have received exactly B's record"
        );
        assert_eq!(
            applied_by_b.applied, 1,
            "B should have received exactly A's record"
        );
        assert_eq!(applied_by_a.conflicts, 0);
        assert_eq!(applied_by_b.conflicts, 0);

        // Reload both vaults from disk and confirm both records are present
        // on both sides.
        let mut vault_a = Vault::open(&dir.path().join("a.db")).unwrap();
        vault_a.unlock(&pw("pw-a")).unwrap();
        let names_a: Vec<String> = vault_a
            .list()
            .unwrap()
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert!(names_a.contains(&"ONLY_ON_A".to_string()));
        assert!(names_a.contains(&"ONLY_ON_B".to_string()));

        let mut vault_b = Vault::open(&dir.path().join("b.db")).unwrap();
        vault_b.unlock(&pw("pw-b")).unwrap();
        let names_b: Vec<String> = vault_b
            .list()
            .unwrap()
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert!(names_b.contains(&"ONLY_ON_A".to_string()));
        assert!(names_b.contains(&"ONLY_ON_B".to_string()));
    }

    /// INV-109, end to end: two real, previously-paired vaults each edit the
    /// *same* record while genuinely disconnected from each other, then sync
    /// over real loopback mutual TLS. Neither device's edit was built on the
    /// other's, so this must land as `SyncOutcome::Conflict` on both sides --
    /// a real deterministic winner becomes the live value, and the losing
    /// edit is recoverable, not discarded. Nothing here is simulated at the
    /// `Store` level; every write goes through the same `Vault::update_secret`
    /// and `run_sync_session` a real two-device conflict would.
    #[test]
    fn two_devices_editing_the_same_record_offline_produce_a_recoverable_conflict() {
        use crate::sync::identity::DeviceIdentity;

        let dir = tempfile::tempdir().unwrap();
        let id_a = DeviceIdentity::load_or_create(&dir.path().join("id_a.json")).unwrap();
        let id_b = DeviceIdentity::load_or_create(&dir.path().join("id_b.json")).unwrap();
        let path_a = dir.path().join("a.db");
        let path_b = dir.path().join("b.db");

        let mut vault_a = Vault::create(&path_a, &pw("pw-a"), fast_kdf()).unwrap();
        vault_a.set_local_device_id(1).unwrap();
        let created = vault_a
            .create_secret(NewSecret {
                name: "SHARED".into(),
                project: "P".into(),
                environment: Environment::Production,
                payload: SecretPayload::ApiKey {
                    value: "original".into(),
                },
                notes: None,
                tags: vec![],
                provider: None,
                expires_ms: None,
            })
            .unwrap();
        let shared_id = created.id;

        let shared_vmk = vault_a.export_vmk_for_pairing(&pw("pw-a")).unwrap();
        let mut vault_b =
            Vault::create_with_vmk(&path_b, &pw("pw-b"), fast_kdf(), shared_vmk).unwrap();
        vault_b.set_local_device_id(2).unwrap();
        drop(vault_a);
        drop(vault_b);

        // First sync: B learns A's record, establishing a common ancestor.
        let (first_a, first_b) = sync_once(&id_a, &id_b, &path_a, &path_b);
        assert_eq!(first_a.applied, 0);
        assert_eq!(first_b.applied, 1);
        // The pushing side must report what it sent, not just what it
        // received -- otherwise it tells the user "0 updated" for a push.
        assert_eq!(first_a.sent, 1);
        assert_eq!(first_b.sent, 0);
        assert_eq!(first_a.conflicts, 0);
        assert_eq!(first_b.conflicts, 0);

        // Now both devices edit the SAME record independently, with no
        // further sync between the edits -- a genuine fork.
        let mut vault_a = Vault::open(&path_a).unwrap();
        vault_a.unlock(&pw("pw-a")).unwrap();
        vault_a.set_local_device_id(1).unwrap();
        vault_a
            .update_secret(
                shared_id,
                crate::model::SecretUpdate {
                    payload: Some(SecretPayload::ApiKey {
                        value: "edited-on-a".into(),
                    }),
                    ..Default::default()
                },
            )
            .unwrap();
        drop(vault_a);

        // Ensure B's edit gets a later wall-clock tick than A's, so the
        // conflict's deterministic winner is predictable in this test.
        std::thread::sleep(std::time::Duration::from_millis(5));

        let mut vault_b = Vault::open(&path_b).unwrap();
        vault_b.unlock(&pw("pw-b")).unwrap();
        vault_b.set_local_device_id(2).unwrap();
        vault_b
            .update_secret(
                shared_id,
                crate::model::SecretUpdate {
                    payload: Some(SecretPayload::ApiKey {
                        value: "edited-on-b".into(),
                    }),
                    ..Default::default()
                },
            )
            .unwrap();
        drop(vault_b);

        // Second sync: the two divergent edits meet.
        let (second_a, second_b) = sync_once(&id_a, &id_b, &path_a, &path_b);
        assert_eq!(second_a.conflicts, 1, "A must detect the fork");
        assert_eq!(second_b.conflicts, 1, "B must detect the fork");

        // B's edit has the later wall clock, so it wins the deterministic
        // tiebreak and becomes the live value on both sides.
        let mut vault_a = Vault::open(&path_a).unwrap();
        vault_a.unlock(&pw("pw-a")).unwrap();
        vault_a.set_local_device_id(1).unwrap();
        let live = vault_a.reveal(shared_id).unwrap();
        assert_eq!(
            live.payload,
            SecretPayload::ApiKey {
                value: "edited-on-b".into()
            }
        );

        // A's own edit was not thrown away -- it is recoverable.
        let conflicts = vault_a.list_conflicts(shared_id).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].record.name, live.name);

        let recovered = vault_a.recover_conflict(&conflicts[0].conflict_id).unwrap();
        assert_eq!(
            vault_a.reveal(recovered.id).unwrap().payload,
            SecretPayload::ApiKey {
                value: "edited-on-a".into()
            }
        );
        assert_ne!(
            recovered.id, shared_id,
            "recovering a conflict must not collide with the live record's id"
        );
        assert_eq!(vault_a.list_conflicts(shared_id).unwrap().len(), 0);
    }

    fn sealed_row(size: usize, device_id: u64) -> StoredRecord {
        let hlc = Hlc {
            wall_ms: 100,
            counter: 0,
            device_id,
        };
        StoredRecord {
            id: SecretId::new(),
            record_version: RECORD_VERSION,
            sealed: vec![0xab; size],
            fingerprint: None,
            created_ms: 100,
            hlc,
            deleted: false,
            version_vector: VersionVector::single(hlc),
        }
    }

    /// Both sides have megabytes to send. With each writing before it reads,
    /// neither would ever get to the reading.
    #[test]
    fn two_large_vaults_do_not_deadlock() {
        let a = Store::open_in_memory().unwrap();
        let b = Store::open_in_memory().unwrap();
        for _ in 0..10 {
            a.insert(&sealed_row(200 * 1024, 1)).unwrap();
            b.insert(&sealed_row(200 * 1024, 2)).unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let limit = Some(std::time::Duration::from_secs(20));

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(limit).unwrap();
            stream.set_write_timeout(limit).unwrap();
            run_sync_session(&mut stream, &a, SyncRole::Server).unwrap()
        });
        let mut stream = TcpStream::connect(addr).unwrap();
        stream.set_read_timeout(limit).unwrap();
        stream.set_write_timeout(limit).unwrap();
        let client = run_sync_session(&mut stream, &b, SyncRole::Client).unwrap();

        assert_eq!((client.applied, client.sent), (10, 10));
        assert!(!client.incomplete);
        assert_eq!(server.join().unwrap().applied, 10);
    }

    #[test]
    fn a_vault_too_big_for_one_message_is_split_and_never_stalls() {
        let store = Store::open_in_memory().unwrap();
        let ids: Vec<String> = (0..3)
            .map(|_| {
                let row = sealed_row(1000, 1);
                store.insert(&row).unwrap();
                row.id.to_string()
            })
            .collect();

        let (batch, held_back) = collect_records(&store, &ids, 9_000).unwrap();
        assert_eq!((batch.len(), held_back), (2, true));
        // Even a single record over the budget is sent.
        let (batch, held_back) = collect_records(&store, &ids, 10).unwrap();
        assert_eq!((batch.len(), held_back), (1, true));
        let (batch, held_back) = collect_records(&store, &ids, 1_000_000).unwrap();
        assert_eq!((batch.len(), held_back), (3, false));
    }

    #[test]
    fn rows_this_build_cannot_read_are_not_stored() {
        let mut newer = sealed_row(8, 1);
        newer.record_version = RECORD_VERSION + 1;
        assert!(!storable(&newer));
        assert!(!storable(&sealed_row(0, 1)));
        let mut tombstone = sealed_row(0, 1);
        tombstone.deleted = true;
        assert!(storable(&tombstone));
        assert!(storable(&sealed_row(8, 1)));
    }

    #[test]
    fn a_message_over_the_limit_is_refused_and_a_short_one_errors() {
        use std::io::Cursor;
        let mut wire = 100u32.to_le_bytes().to_vec();
        wire.extend_from_slice(b"[]");
        assert!(read_json_limited::<_, Vec<u8>>(&mut Cursor::new(&wire), 50).is_err());
        assert!(read_json_limited::<_, Vec<u8>>(&mut Cursor::new(&wire), 200).is_err());
    }

    /// Release-scale regression: a full 1,000-record vault must converge over
    /// the real mutual-TLS protocol without truncation, duplicates, or a
    /// second full transfer. Timings are printed for the Windows QA report but
    /// are not asserted because CI host performance varies considerably.
    #[test]
    fn one_thousand_records_converge_and_idle_resync_is_empty() {
        use crate::sync::identity::DeviceIdentity;

        let dir = tempfile::tempdir().unwrap();
        let id_a = DeviceIdentity::load_or_create(&dir.path().join("id_a.json")).unwrap();
        let id_b = DeviceIdentity::load_or_create(&dir.path().join("id_b.json")).unwrap();
        let path_a = dir.path().join("a.db");
        let path_b = dir.path().join("b.db");

        let mut vault_a = Vault::create(&path_a, &pw("pw-a"), fast_kdf()).unwrap();
        vault_a.set_local_device_id(1).unwrap();
        let shared_vmk = vault_a.export_vmk_for_pairing(&pw("pw-a")).unwrap();
        let mut vault_b =
            Vault::create_with_vmk(&path_b, &pw("pw-b"), fast_kdf(), shared_vmk).unwrap();
        vault_b.set_local_device_id(2).unwrap();

        let create_started = std::time::Instant::now();
        for index in 0..1_000 {
            vault_a
                .create_secret(NewSecret {
                    name: format!("PERF_SECRET_{index:04}"),
                    project: format!("Project {:02}", index % 50),
                    environment: match index % 3 {
                        0 => Environment::Development,
                        1 => Environment::Staging,
                        _ => Environment::Production,
                    },
                    payload: SecretPayload::ApiKey {
                        value: format!("FAKE_PERFORMANCE_VALUE_{index:04}"),
                    },
                    notes: Some(format!("Unicode QA note {index}: café 東京")),
                    tags: vec!["qa".into(), format!("batch-{}", index % 10)],
                    provider: Some("Performance QA".into()),
                    expires_ms: None,
                })
                .unwrap();
        }
        eprintln!("created 1000 records in {:?}", create_started.elapsed());
        drop(vault_a);
        drop(vault_b);

        let sync_started = std::time::Instant::now();
        let (first_a, first_b) = sync_once(&id_a, &id_b, &path_a, &path_b);
        let first_elapsed = sync_started.elapsed();
        eprintln!("synced 1000 records over mutual TLS in {first_elapsed:?}");
        assert_eq!(first_a.applied, 0);
        assert_eq!(first_b.applied, 1_000);
        assert_eq!(first_a.conflicts + first_b.conflicts, 0);

        let mut vault_b = Vault::open(&path_b).unwrap();
        vault_b.unlock(&pw("pw-b")).unwrap();
        let summaries = vault_b.list().unwrap();
        assert_eq!(summaries.len(), 1_000);
        let sample = summaries
            .iter()
            .find(|record| record.name == "PERF_SECRET_0777")
            .unwrap();
        let revealed = vault_b.reveal(sample.id).unwrap();
        assert_eq!(
            revealed.payload,
            SecretPayload::ApiKey {
                value: "FAKE_PERFORMANCE_VALUE_0777".into()
            }
        );
        assert_eq!(revealed.project, "Project 27");
        assert_eq!(
            revealed.notes.as_deref(),
            Some("Unicode QA note 777: café 東京")
        );
        drop(vault_b);

        let second_started = std::time::Instant::now();
        let (second_a, second_b) = sync_once(&id_a, &id_b, &path_a, &path_b);
        eprintln!("idle resync completed in {:?}", second_started.elapsed());
        assert_eq!((second_a.applied, second_b.applied), (0, 0));
    }

    /// A second sync with nothing new to exchange must apply zero records --
    /// otherwise every idle sync would re-transfer the whole vault forever.
    #[test]
    fn a_second_sync_with_nothing_new_applies_nothing() {
        use crate::sync::identity::DeviceIdentity;

        let dir = tempfile::tempdir().unwrap();
        let id_a = DeviceIdentity::load_or_create(&dir.path().join("id_a.json")).unwrap();
        let id_b = DeviceIdentity::load_or_create(&dir.path().join("id_b.json")).unwrap();
        let path_a = dir.path().join("a.db");
        let path_b = dir.path().join("b.db");

        let mut vault_a = Vault::create(&path_a, &pw("pw-a"), fast_kdf()).unwrap();
        vault_a
            .create_secret(NewSecret {
                name: "SHARED".into(),
                project: "P".into(),
                environment: Environment::Production,
                payload: SecretPayload::ApiKey { value: "v".into() },
                notes: None,
                tags: vec![],
                provider: None,
                expires_ms: None,
            })
            .unwrap();
        // Give B a vault of its own to sync into -- an empty one is fine.
        Vault::create(&path_b, &pw("pw-b"), fast_kdf()).unwrap();

        // First sync: B learns A's one record.
        sync_once(&id_a, &id_b, &path_a, &path_b);

        // Second sync: nothing has changed on either side.
        let (applied_a, applied_b) = sync_once(&id_a, &id_b, &path_a, &path_b);
        assert_eq!(
            (applied_a.applied, applied_b.applied),
            (0, 0),
            "an idle second sync must transfer nothing"
        );
    }

    fn fast_kdf() -> crate::crypto::kdf::KdfParams {
        crate::crypto::kdf::KdfParams {
            memory_kib: 19 * 1024,
            iterations: 2,
            parallelism: 1,
        }
    }

    /// Runs one sync session between A (server) and B (client) and returns
    /// (records A applied, records B applied).
    ///
    /// Each side opens its *own* `rusqlite::Connection` to its own vault
    /// file, inside its own thread, rather than sharing one `Store` across
    /// the thread boundary -- `Connection` is `Send` but not `Sync` (it
    /// caches prepared statements behind a `RefCell`), so a shared `&Store`
    /// cannot cross threads at all, scoped or not. This mirrors how the real
    /// Tauri integration will work too: the sync session for a given peer
    /// gets its own connection, never one shared with the main vault state.
    fn sync_once(
        id_a: &crate::sync::identity::DeviceIdentity,
        id_b: &crate::sync::identity::DeviceIdentity,
        path_a: &std::path::Path,
        path_b: &std::path::Path,
    ) -> (SyncSessionResult, SyncSessionResult) {
        use crate::sync::transport;

        let trusted_by_a = transport::TrustedFingerprints::new([id_b.fingerprint()]);
        let trusted_by_b = transport::TrustedFingerprints::new([id_a.fingerprint()]);
        let server_conf = Arc::new(transport::server_config(id_a, trusted_by_a).unwrap());
        let client_conf = Arc::new(transport::client_config(id_b, trusted_by_b).unwrap());

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        std::thread::scope(|scope| {
            let client_thread = scope.spawn(move || {
                let store_b = Store::open(path_b).unwrap();
                let stream = TcpStream::connect(addr).unwrap();
                let mut conn = rustls::ClientConnection::new(
                    client_conf,
                    transport::placeholder_server_name(),
                )
                .unwrap();
                let mut stream = stream;
                let mut tls = rustls::Stream::new(&mut conn, &mut stream);
                run_sync_session(&mut tls, &store_b, SyncRole::Server).unwrap()
            });

            let store_a = Store::open(path_a).unwrap();
            let (stream, _) = listener.accept().unwrap();
            let mut conn = rustls::ServerConnection::new(server_conf).unwrap();
            let mut stream = stream;
            let mut tls = rustls::Stream::new(&mut conn, &mut stream);
            let applied_a = run_sync_session(&mut tls, &store_a, SyncRole::Client).unwrap();

            let applied_b = client_thread.join().unwrap();
            (applied_a, applied_b)
        })
    }
}
