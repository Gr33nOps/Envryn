//! The vault: a locked/unlocked state machine over the store.
//!
//! Every operation that touches secret material lives here, because this is
//! the only layer holding keys. [`crate::storage`] below it moves opaque bytes;
//! callers above it hold a `Vault` and can do nothing without unlocking it.
//!
//! Locking drops [`UnlockedState`], which zeroizes every derived key and the
//! in-memory index in one step. There is no path that clears three keys and
//! forgets the fourth.

use std::path::Path;

use zeroize::Zeroizing;

use crate::crypto::aead::{self, Sealed};
use crate::crypto::fingerprint;
use crate::crypto::kdf::{self, KdfParams, SALT_LEN};
use crate::crypto::keys::{KeySlot, SymmetricKey, VaultKeys, VaultMasterKey, KEY_LEN};
use crate::error::{Error, Result};
use crate::model::{
    self, Environment, NewSecret, SecretId, SecretPayload, SecretRecord, SecretSummary,
    SecretUpdate, TrustedDevice, VaultProject,
};
use crate::platform;
use crate::storage::{meta_keys, ConflictRecord, Hlc, Store, StoredRecord, RECORD_VERSION};

pub const CRYPTO_VERSION: u32 = 1;

/// The decrypted losing side of a genuine concurrent edit (INV-109), paired
/// with the id needed to act on it -- see [`Vault::list_conflicts`].
#[derive(Debug, Clone, serde::Serialize, ts_rs::TS)]
#[ts(export)]
pub struct ConflictSummary {
    pub conflict_id: String,
    /// A summary, not the record: listing conflicts must not hand every
    /// preserved value to the UI at once.
    pub record: SecretSummary,
}

/// Keys and decrypted records held only while unlocked.
struct UnlockedState {
    keys: VaultKeys,
    /// The in-memory index. Search runs here rather than in SQL, which is why
    /// the database needs no plaintext columns at all
    /// (docs/CRYPTOGRAPHY.md section 4).
    index: Vec<SecretRecord>,
    /// Numeric id this device stamps its own writes with, for HLC
    /// tie-breaking. Zero until [`Vault::set_local_device_id`] is called
    /// (which the IPC layer does once, right after unlock, from the
    /// installation's `DeviceIdentity` fingerprint) -- a vault that has
    /// never been paired simply never needs to break a tie against a peer,
    /// so zero is a harmless default rather than a placeholder that must be
    /// fixed before anything works.
    local_device_id: u64,
    /// The most recent HLC this device has produced or observed, advanced by
    /// [`Vault::tick_hlc`]. Seeded from the newest clock in the store at
    /// unlock and again after a sync (see [`Store::latest_hlc`]), so an edit
    /// always orders after the value it was made on, even when this device's
    /// wall clock runs behind a peer's.
    last_hlc: Hlc,
    /// Rows that could not be read when the index was last loaded. They stay
    /// in the database untouched; see [`Vault::unreadable_records`].
    unreadable: usize,
}

impl Drop for UnlockedState {
    fn drop(&mut self) {
        // VaultKeys zeroizes itself. The decrypted index must be cleared too:
        // it holds every secret value in the vault. Clearing the Vec alone
        // would only free the strings, leaving their bytes in the heap.
        model::wipe_records(&mut self.index);
        self.index.clear();
    }
}

pub struct Vault {
    store: Store,
    state: Option<UnlockedState>,
}

impl Vault {
    /// Open an existing vault file without unlocking it.
    pub fn open(path: &Path) -> Result<Self> {
        let store = Store::open(path)?;
        if !store.is_initialised()? {
            return Err(Error::VaultNotFound);
        }
        Ok(Self { store, state: None })
    }

    /// Create a new vault, protected by `password`, with a freshly generated
    /// VMK.
    ///
    /// Refuses if one already exists: the alternative is overwriting somebody's
    /// keys, which destroys every record irrecoverably.
    pub fn create(path: &Path, password: &Zeroizing<String>, params: KdfParams) -> Result<Self> {
        Self::create_with_vmk(path, password, params, VaultMasterKey::generate()?)
    }

    /// Create a new vault seeded with an *existing* VMK rather than a fresh
    /// random one.
    ///
    /// This is what makes device pairing work: two devices that hold the
    /// same VMK derive identical record and fingerprint subkeys, so sealed
    /// rows sync as opaque bytes with no re-encryption at either end (see
    /// docs/CRYPTOGRAPHY.md section 2, "paired devices may each have a
    /// different master password"). The receiving device calls this with the
    /// VMK recovered from [`crate::sync::pairing::open_vmk`] and whatever
    /// local master password the user chooses for *this* device -- the two
    /// need not match.
    pub fn create_with_vmk(
        path: &Path,
        password: &Zeroizing<String>,
        params: KdfParams,
        vmk: VaultMasterKey,
    ) -> Result<Self> {
        let store = Store::open(path)?;
        if store.is_initialised()? {
            return Err(Error::VaultExists);
        }

        let salt = kdf::generate_salt()?;
        let kek = kdf::derive_kek(password, &salt, params)?;
        let wrapped = vmk.wrap(&kek, KeySlot::Password)?;

        let keys = VaultKeys::derive_from(&vmk)?;
        store.set_meta_all(&[
            (
                meta_keys::CRYPTO_VERSION,
                CRYPTO_VERSION.to_le_bytes().as_slice(),
            ),
            (meta_keys::KDF_SALT, salt.as_slice()),
            (meta_keys::KDF_PARAMS, &serde_json::to_vec(&params)?),
            (&wrapped_key(KeySlot::Password), wrapped.as_bytes()),
        ])?;

        Ok(Self {
            store,
            state: Some(UnlockedState {
                keys,
                index: Vec::new(),
                local_device_id: 0,
                last_hlc: Hlc::ZERO,
                unreadable: 0,
            }),
        })
    }

    /// Whether a usable vault exists at `path`.
    ///
    /// Not the same as "the file exists": an interrupted first run leaves an
    /// empty database behind, and treating that as a vault would strand the
    /// user on an unlock screen no password can pass. A file that is there but
    /// cannot be opened (damaged, or written by a newer version) *does* count,
    /// so nobody is ever invited to create a new vault over it.
    pub fn exists_at(path: &Path) -> bool {
        path.exists() && !matches!(Self::open(path), Err(Error::VaultNotFound))
    }

    pub fn is_unlocked(&self) -> bool {
        self.state.is_some()
    }

    /// Unlock with the master password.
    ///
    /// Every failure -- absent slot, wrong password, tampered wrapper, corrupt
    /// parameters -- surfaces as `AuthenticationFailed`. Distinguishing them
    /// would tell an attacker holding the file which guess was closer
    /// (INV-006).
    pub fn unlock(&mut self, password: &Zeroizing<String>) -> Result<()> {
        let stored_version = self
            .store
            .get_meta(meta_keys::CRYPTO_VERSION)?
            .ok_or(Error::VaultNotFound)?;
        let version = u32::from_le_bytes(
            stored_version
                .get(..4)
                .and_then(|b| b.try_into().ok())
                .ok_or(Error::AuthenticationFailed)?,
        );
        if version > CRYPTO_VERSION {
            return Err(Error::UnsupportedVersion {
                found: version,
                supported: CRYPTO_VERSION,
            });
        }

        let salt_bytes = self
            .store
            .get_meta(meta_keys::KDF_SALT)?
            .ok_or(Error::AuthenticationFailed)?;
        let salt: [u8; SALT_LEN] = salt_bytes
            .as_slice()
            .try_into()
            .map_err(|_| Error::AuthenticationFailed)?;

        let params: KdfParams = self
            .store
            .get_meta(meta_keys::KDF_PARAMS)?
            .ok_or(Error::AuthenticationFailed)
            .and_then(|b| serde_json::from_slice(&b).map_err(|_| Error::AuthenticationFailed))?;

        let wrapped_bytes = self
            .store
            .get_meta(&wrapped_key(KeySlot::Password))?
            .ok_or(Error::AuthenticationFailed)?;
        let wrapped = Sealed::from_bytes(wrapped_bytes).map_err(|_| Error::AuthenticationFailed)?;

        let kek = kdf::derive_kek(password, &salt, params)?;
        let vmk = VaultMasterKey::unwrap_from(&kek, &wrapped, KeySlot::Password)?;
        self.open_with_keys(VaultKeys::derive_from(&vmk)?)
    }

    /// The part of unlocking both key slots share: load the index and enter
    /// the unlocked state.
    fn open_with_keys(&mut self, keys: VaultKeys) -> Result<()> {
        self.purge_expired_tombstones()?;
        let (index, unreadable) = load_index(&self.store, &keys.record)?;
        let last_hlc = self.store.latest_hlc()?;
        self.state = Some(UnlockedState {
            keys,
            index,
            local_device_id: 0,
            last_hlc,
            unreadable,
        });
        Ok(())
    }

    /// Lock the vault.
    ///
    /// Infallible by design. A lock path that can return an error is a lock
    /// path that can leave the vault open, so the WAL checkpoint is attempted
    /// and its result deliberately discarded -- failing to tidy the sidecar
    /// file is not a reason to keep keys in memory.
    pub fn lock(&mut self) {
        self.state = None;
        let _ = self.store.checkpoint();
    }

    fn state(&self) -> Result<&UnlockedState> {
        self.state.as_ref().ok_or(Error::Locked)
    }

    fn state_mut(&mut self) -> Result<&mut UnlockedState> {
        self.state.as_mut().ok_or(Error::Locked)
    }

    /// Set the numeric id this vault stamps its own writes with, for HLC
    /// tie-breaking against synced peers. Called once by the IPC layer right
    /// after unlock, derived from the installation's `DeviceIdentity`
    /// fingerprint (`storage::Hlc::device_id_from_fingerprint_bytes`) -- the
    /// vault itself has no dependency on device identity or the network
    /// (`sync` depends on `storage` and `vault`, never the reverse).
    pub fn set_local_device_id(&mut self, id: u64) -> Result<()> {
        self.state_mut()?.local_device_id = id;
        Ok(())
    }

    /// As [`Vault::set_local_device_id`], for when the installation's identity
    /// could not be read. Uses an id kept in this vault file instead, created
    /// on first need, so a damaged identity file costs sync and not access to
    /// the vault. Random rather than derived from the keys: every paired
    /// device holds the same keys, and the id has to differ between them.
    pub fn use_fallback_device_id(&mut self) -> Result<()> {
        self.state()?;
        let stored = self
            .store
            .get_meta(meta_keys::DEVICE_ID)?
            .and_then(|b| <[u8; 8]>::try_from(b).ok());
        let bytes = match stored {
            Some(bytes) => bytes,
            None => {
                let fresh = uuid::Uuid::now_v7().as_u64_pair().1.to_le_bytes();
                self.store.set_meta(meta_keys::DEVICE_ID, &fresh)?;
                fresh
            }
        };
        self.set_local_device_id(u64::from_le_bytes(bytes))
    }

    /// Advance and return this vault's HLC for a new local write.
    fn tick_hlc(&mut self) -> Result<Hlc> {
        let state = self.state_mut()?;
        let next = state.last_hlc.tick(state.local_device_id, now_ms());
        state.last_hlc = next;
        Ok(next)
    }

    // --- reads --------------------------------------------------------------

    /// List records as summaries.
    ///
    /// Returns [`SecretSummary`], which has no field capable of holding secret
    /// material. Listing therefore cannot leak a value regardless of what the
    /// caller does with the result (specification section 24).
    pub fn list(&self) -> Result<Vec<SecretSummary>> {
        Ok(self.state()?.index.iter().map(|r| r.summary()).collect())
    }

    /// Reveal one record's secret material.
    ///
    /// The deliberate counterpart to `list`: obtaining a value is a distinct,
    /// named, single-record operation, so "reveal" is auditable at the call
    /// site and gateable in the UI.
    pub fn reveal(&self, id: SecretId) -> Result<SecretRecord> {
        self.state()?
            .index
            .iter()
            .find(|r| r.id == id)
            .cloned()
            .ok_or(Error::NotFound)
    }

    pub fn count(&self) -> Result<usize> {
        Ok(self.state()?.index.len())
    }

    /// How many stored records could not be read and are therefore missing
    /// from [`Vault::list`]. One damaged row must not lock the user out of all
    /// the others, but it must not vanish without a word either.
    pub fn unreadable_records(&self) -> Result<usize> {
        Ok(self.state()?.unreadable)
    }

    /// Re-read the in-memory index from the store, replacing the cached copy.
    ///
    /// The index is loaded once at unlock and then served from memory (that is
    /// what `list`/`reveal`/`search` read), so a write that reaches the
    /// database through *another* connection is invisible until this refreshes
    /// it. A sync session is exactly that case: `src-tauri/src/sync.rs` opens
    /// its own `Store` handle and applies reconciled rows there, never through
    /// this `Vault`. Without a reload afterwards, a device that just received
    /// new or updated secrets over sync keeps showing its pre-sync list until
    /// it is relocked or the app restarts -- the rows are in the database, but
    /// this cached index still predates them. The store is WAL-mode, so this
    /// connection sees the other connection's committed rows on the next read.
    /// Requires the vault to be unlocked.
    pub fn reload_index(&mut self) -> Result<()> {
        let (index, unreadable) = load_index(&self.store, &self.state()?.keys.record)?;
        let newest = self.store.latest_hlc()?;
        let state = self.state_mut()?;
        model::wipe_records(&mut state.index);
        state.index = index;
        state.unreadable = unreadable;
        // Local edits from here on must order after everything just received.
        state.last_hlc = state.last_hlc.max(newest);
        Ok(())
    }

    /// List explicitly created projects. Projects inferred from existing
    /// secret records are merged by the UI so older vaults need no migration.
    pub fn list_projects(&self) -> Result<Vec<VaultProject>> {
        let state = self.state()?;
        let Some(bytes) = self.store.get_meta(meta_keys::PROJECTS)? else {
            return Ok(Vec::new());
        };
        let sealed = Sealed::from_bytes(bytes)?;
        let plaintext = aead::open(&state.keys.record, &sealed, projects_aad())?;
        Ok(serde_json::from_slice(&plaintext)?)
    }

    /// Create a project independently of secrets, allowing an empty project
    /// to appear immediately instead of redirecting into the secret form.
    pub fn create_project(&mut self, name: &str) -> Result<VaultProject> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(Error::InvalidInput("a project needs a name"));
        }
        if trimmed.len() > model::limits::MAX_PROJECT {
            return Err(Error::InvalidInput("project name is too long"));
        }
        let mut projects = self.list_projects()?;
        if projects
            .iter()
            .any(|project| same_project(&project.name, trimmed))
        {
            return Err(Error::InvalidInput(
                "a project with that name already exists",
            ));
        }
        let project = VaultProject {
            id: uuid::Uuid::now_v7().to_string(),
            name: trimmed.to_string(),
            created_ms: now_ms(),
        };
        projects.push(project.clone());
        projects.sort_by_key(|project| project.name.to_lowercase());
        self.save_projects(&projects)?;
        Ok(project)
    }

    /// Rename a project, moving every secret filed under it along with it.
    ///
    /// The project entry keeps its stable id. All of it is one transaction, so
    /// an interruption cannot leave half the secrets under each name.
    pub fn rename_project(&mut self, id: &str, name: &str) -> Result<VaultProject> {
        let current = self
            .list_projects()?
            .into_iter()
            .find(|project| project.id == id)
            .ok_or(Error::NotFound)?
            .name;
        self.rename_project_by_name(&current, name)
    }

    /// As [`Vault::rename_project`], for a project known only by the name its
    /// secrets carry (records written before projects had entries of their
    /// own). Such a project gains an entry here.
    pub fn rename_project_by_name(&mut self, current: &str, name: &str) -> Result<VaultProject> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(Error::InvalidInput("a project needs a name"));
        }
        if trimmed.len() > model::limits::MAX_PROJECT {
            return Err(Error::InvalidInput("project name is too long"));
        }
        let mut projects = self.list_projects()?;
        // Changing only the capitalisation is a rename, not a collision.
        if !same_project(current, trimmed)
            && (projects.iter().any(|p| same_project(&p.name, trimmed))
                || self
                    .state()?
                    .index
                    .iter()
                    .any(|r| same_project(&r.project, trimmed)))
        {
            return Err(Error::InvalidInput(
                "a project with that name already exists",
            ));
        }

        let now = now_ms();
        let mut moved: Vec<SecretRecord> = self
            .state()?
            .index
            .iter()
            .filter(|r| same_project(&r.project, current))
            .cloned()
            .collect();
        let renamed = match projects
            .iter_mut()
            .find(|project| same_project(&project.name, current))
        {
            Some(project) => {
                project.name = trimmed.to_string();
                project.clone()
            }
            None if moved.is_empty() => return Err(Error::NotFound),
            None => {
                let project = VaultProject {
                    id: uuid::Uuid::now_v7().to_string(),
                    name: trimmed.to_string(),
                    created_ms: now,
                };
                projects.push(project.clone());
                project
            }
        };
        projects.sort_by_key(|project| project.name.to_lowercase());

        let mut rows = Vec::with_capacity(moved.len());
        for record in &mut moved {
            record.project = trimmed.to_string();
            record.updated_ms = now;
            let hlc = self.tick_hlc()?;
            rows.push(seal_record(record, &self.state()?.keys, hlc)?);
        }
        let sealed_projects = self.seal_projects(&projects)?;
        self.store.atomically(|store| {
            for row in &rows {
                store.update(row)?;
            }
            store.set_meta(meta_keys::PROJECTS, sealed_projects.as_bytes())
        })?;
        model::wipe_records(&mut moved);

        for record in &mut self.state_mut()?.index {
            if same_project(&record.project, current) {
                record.project = trimmed.to_string();
                record.updated_ms = now;
            }
        }
        Ok(renamed)
    }

    /// Delete a project and every secret filed under it. Returns how many
    /// secrets were deleted.
    ///
    /// Matches the name case-insensitively, the same way the UI groups
    /// projects, so a project inferred from older records (no metadata entry)
    /// is deleted exactly as completely as a first-class one. Secrets are
    /// soft-deleted like [`Vault::delete_secret`] does, so the deletions sync
    /// to paired devices as tombstones rather than silently reappearing on the
    /// next sync. One transaction: the project goes entirely or not at all.
    pub fn delete_project(&mut self, name: &str) -> Result<usize> {
        let target = name.trim();
        if target.is_empty() {
            return Err(Error::InvalidInput("a project needs a name"));
        }
        let ids: Vec<SecretId> = self
            .state()?
            .index
            .iter()
            .filter(|record| same_project(&record.project, target))
            .map(|record| record.id)
            .collect();
        let mut projects = self.list_projects()?;
        let before = projects.len();
        projects.retain(|project| !same_project(&project.name, target));
        if projects.len() == before && ids.is_empty() {
            return Err(Error::NotFound);
        }

        let mut deletions = Vec::with_capacity(ids.len());
        for id in &ids {
            deletions.push((*id, self.tick_hlc()?));
        }
        let sealed_projects = self.seal_projects(&projects)?;
        self.store.atomically(|store| {
            for (id, hlc) in &deletions {
                store.soft_delete(*id, *hlc)?;
            }
            store.set_meta(meta_keys::PROJECTS, sealed_projects.as_bytes())
        })?;
        self.forget(|record| same_project(&record.project, target))?;
        Ok(ids.len())
    }

    /// Drop matching records from the in-memory index, wiping them first.
    fn forget(&mut self, matches: impl Fn(&SecretRecord) -> bool) -> Result<()> {
        self.state_mut()?.index.retain_mut(|record| {
            let drop_it = matches(record);
            if drop_it {
                record.wipe();
            }
            !drop_it
        });
        Ok(())
    }

    fn seal_projects(&self, projects: &[VaultProject]) -> Result<Sealed> {
        let plaintext = Zeroizing::new(serde_json::to_vec(projects)?);
        aead::seal(&self.state()?.keys.record, &plaintext, projects_aad())
    }

    fn save_projects(&self, projects: &[VaultProject]) -> Result<()> {
        let sealed = self.seal_projects(projects)?;
        self.store.set_meta(meta_keys::PROJECTS, sealed.as_bytes())
    }

    /// Search the in-memory index.
    ///
    /// Matches on name, project, provider and tags -- never on the secret
    /// value. Matching values would let someone confirm a guessed credential
    /// by typing it into the search box.
    pub fn search(&self, query: &str) -> Result<Vec<SecretSummary>> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return self.list();
        }
        Ok(self
            .state()?
            .index
            .iter()
            .filter(|r| {
                r.name.to_lowercase().contains(&needle)
                    || r.project.to_lowercase().contains(&needle)
                    || r.provider
                        .as_deref()
                        .is_some_and(|p| p.to_lowercase().contains(&needle))
                    || r.tags.iter().any(|t| t.to_lowercase().contains(&needle))
            })
            .map(|r| r.summary())
            .collect())
    }

    /// Live records sharing an exact value with `id`.
    ///
    /// Deterministic, via keyed fingerprints (docs/CRYPTOGRAPHY.md section 5).
    pub fn duplicates_of(&self, id: SecretId) -> Result<Vec<SecretId>> {
        let state = self.state()?;
        let record = state
            .index
            .iter()
            .find(|r| r.id == id)
            .ok_or(Error::NotFound)?;

        let Some(material) = record.payload.fingerprint_material() else {
            return Ok(Vec::new());
        };
        let fp = fingerprint::fingerprint(&state.keys.fingerprint, material)?;

        Ok(self
            .store
            .find_by_fingerprint(&fp)?
            .into_iter()
            .filter(|other| *other != id)
            .collect())
    }

    /// Preserved conflicts for one record (INV-109), decrypted for review.
    /// The live value (what `list`/`reveal` show) already reflects whichever
    /// side won the original Hlc tiebreak; these are the side(s) that lost,
    /// kept rather than silently discarded.
    pub fn list_conflicts(&self, id: SecretId) -> Result<Vec<ConflictSummary>> {
        let state = self.state()?;
        Ok(summarise_conflicts(
            self.store.list_conflicts(id)?,
            &state.keys.record,
        ))
    }

    /// Total preserved conflicts across the vault, for a summary badge.
    pub fn count_conflicts(&self) -> Result<i64> {
        self.store.count_conflicts()
    }

    /// Every preserved conflict across the whole vault, decrypted for a
    /// review screen that does not already know which record ids have one
    /// (unlike `list_conflicts`, scoped to a caller-supplied id).
    pub fn list_all_conflicts(&self) -> Result<Vec<ConflictSummary>> {
        let state = self.state()?;
        Ok(summarise_conflicts(
            self.store.list_all_conflicts()?,
            &state.keys.record,
        ))
    }

    /// Keep a preserved conflict as a brand-new record -- its own id, its own
    /// HLC -- rather than merging it back into the record that won the
    /// original conflict. Once a user decides "I want to keep both edits,"
    /// the two are no longer the same record: they can now evolve
    /// independently, which a fresh id makes possible.
    ///
    /// The new record is written and the conflict removed in one transaction:
    /// until the copy is safely stored, the preserved edit stays where it is.
    pub fn recover_conflict(&mut self, conflict_id: &str) -> Result<SecretSummary> {
        let record = {
            let state = self.state()?;
            let losing = self
                .store
                .get_conflict(conflict_id)?
                .ok_or(Error::NotFound)?;
            open_record(&losing.record, &state.keys.record)?
        };
        let now = now_ms();
        let record = SecretRecord {
            id: SecretId::new(),
            created_ms: now,
            updated_ms: now,
            ..record
        };
        let hlc = self.tick_hlc()?;
        let stored = seal_record(&record, &self.state()?.keys, hlc)?;
        self.store.atomically(|store| {
            store.insert(&stored)?;
            store.delete_conflict(conflict_id)
        })?;

        let summary = record.summary();
        self.state_mut()?.index.insert(0, record);
        Ok(summary)
    }

    /// Discard a preserved conflict without keeping it as a record -- the
    /// user reviewed it and decided the value that won the original tiebreak
    /// is the one they want.
    pub fn discard_conflict(&mut self, conflict_id: &str) -> Result<()> {
        self.store.delete_conflict(conflict_id)?;
        Ok(())
    }

    // --- writes -------------------------------------------------------------

    pub fn create_secret(&mut self, input: NewSecret) -> Result<SecretSummary> {
        model::validate_new(&input)?;

        let now = now_ms();
        let record = SecretRecord {
            id: SecretId::new(),
            name: input.name.trim().to_string(),
            project: input.project,
            environment: input.environment,
            payload: input.payload,
            notes: input.notes,
            tags: input.tags,
            provider: input.provider,
            created_ms: now,
            updated_ms: now,
            rotated_ms: None,
            expires_ms: input.expires_ms,
        };

        let hlc = self.tick_hlc()?;
        let stored = seal_record(&record, &self.state()?.keys, hlc)?;
        self.store.insert(&stored)?;

        let summary = record.summary();
        self.state_mut()?.index.insert(0, record);
        Ok(summary)
    }

    /// Insert fully-formed records exactly as given -- id, timestamps, and
    /// all -- bypassing the "assign a new id, stamp now" path
    /// [`Vault::create_secret`] uses.
    ///
    /// The only caller is backup restore ([`crate::backup::restore`] feeding
    /// into this). Reconstructing prior state should reproduce it faithfully
    /// rather than treating every restored record as newly created at the
    /// moment of restore. It does, however, get a fresh local HLC tick:
    /// `SecretRecord` carries no HLC of its own (that lives only in
    /// `StoredRecord`, one layer down), so from the sync system's point of
    /// view a restored record is indistinguishable from a freshly written
    /// one -- consistent with backups being data-only (see `crate::backup`).
    ///
    /// All of them or none, in one transaction: a large restore costs one disk
    /// flush rather than one per secret.
    pub fn import_records(&mut self, records: Vec<SecretRecord>) -> Result<()> {
        let mut rows = Vec::with_capacity(records.len());
        for record in &records {
            if record.name.trim().is_empty() {
                return Err(Error::InvalidInput("a secret needs a name"));
            }
            model::validate_payload(&record.payload)?;
            let hlc = self.tick_hlc()?;
            rows.push(seal_record(record, &self.state()?.keys, hlc)?);
        }
        self.store.atomically(|store| {
            for row in &rows {
                store.insert(row)?;
            }
            Ok(())
        })?;
        self.state_mut()?.index.splice(0..0, records);
        Ok(())
    }

    /// [`Vault::import_records`] for a single record.
    pub fn import_record(&mut self, record: SecretRecord) -> Result<()> {
        self.import_records(vec![record])
    }

    /// Every record, fully decrypted.
    ///
    /// This is one of exactly two places in Envryn that ever produce every
    /// secret value in the vault at once -- the other is
    /// [`crate::backup::create`], which is this method's only caller. It
    /// grants no capability an attacker with unlock access does not already
    /// have via repeated [`Vault::reveal`] calls; it exists so backup export
    /// can be one explicit, clearly-labelled action instead of many silent
    /// ones. See `src-tauri/src/ipc.rs` for why every other list-shaped IPC
    /// command deliberately returns summaries instead.
    pub fn export_all(&self) -> Result<Vec<SecretRecord>> {
        Ok(self.state()?.index.clone())
    }

    pub fn update_secret(&mut self, id: SecretId, update: SecretUpdate) -> Result<SecretSummary> {
        let state = self.state()?;
        let position = state
            .index
            .iter()
            .position(|r| r.id == id)
            .ok_or(Error::NotFound)?;

        let mut record = state.index.get(position).ok_or(Error::NotFound)?.clone();

        if let Some(name) = update.name {
            record.name = name.trim().to_string();
        }
        if let Some(project) = update.project {
            record.project = project;
        }
        if let Some(environment) = update.environment {
            record.environment = environment;
        }
        if let Some(payload) = update.payload {
            record.payload = payload;
        }
        if let Some(notes) = update.notes {
            record.notes = notes;
        }
        if let Some(tags) = update.tags {
            record.tags = tags;
        }
        if let Some(provider) = update.provider {
            record.provider = provider;
        }
        if let Some(expires) = update.expires_ms {
            record.expires_ms = expires;
        }

        let now = now_ms();
        record.updated_ms = now;
        if update.mark_rotated {
            record.rotated_ms = Some(now);
        }

        // The same limits a new secret has to meet, so an edit cannot store
        // something creation would have refused.
        model::validate_record(&record)?;

        let hlc = self.tick_hlc()?;
        let stored = seal_record(&record, &self.state()?.keys, hlc)?;
        self.store.update(&stored)?;

        let summary = record.summary();
        let state = self.state_mut()?;
        if let Some(slot) = state.index.get_mut(position) {
            std::mem::replace(slot, record).wipe();
        }
        Ok(summary)
    }

    pub fn delete_secret(&mut self, id: SecretId) -> Result<()> {
        self.state()?;
        let hlc = self.tick_hlc()?;
        self.store.soft_delete(id, hlc)?;
        self.forget(|r| r.id == id)
    }

    /// Change the master password.
    ///
    /// Rewraps the VMK and nothing else, so this is instant regardless of vault
    /// size and cannot half-complete, leaving some records readable and others
    /// not (docs/CRYPTOGRAPHY.md section 2).
    pub fn change_password(
        &mut self,
        current: &Zeroizing<String>,
        new: &Zeroizing<String>,
        params: KdfParams,
    ) -> Result<()> {
        let salt_bytes = self
            .store
            .get_meta(meta_keys::KDF_SALT)?
            .ok_or(Error::AuthenticationFailed)?;
        let salt: [u8; SALT_LEN] = salt_bytes
            .as_slice()
            .try_into()
            .map_err(|_| Error::AuthenticationFailed)?;

        let old_params: KdfParams = self
            .store
            .get_meta(meta_keys::KDF_PARAMS)?
            .ok_or(Error::AuthenticationFailed)
            .and_then(|b| serde_json::from_slice(&b).map_err(|_| Error::AuthenticationFailed))?;

        let wrapped_bytes = self
            .store
            .get_meta(&wrapped_key(KeySlot::Password))?
            .ok_or(Error::AuthenticationFailed)?;
        let wrapped = Sealed::from_bytes(wrapped_bytes).map_err(|_| Error::AuthenticationFailed)?;

        let old_kek = kdf::derive_kek(current, &salt, old_params)?;
        let vmk = VaultMasterKey::unwrap_from(&old_kek, &wrapped, KeySlot::Password)?;

        // A fresh salt, so the new password is not derived over the old one's
        // parameters and an attacker with both wrappers gains nothing.
        let new_salt = kdf::generate_salt()?;
        let new_kek = kdf::derive_kek(new, &new_salt, params)?;
        let rewrapped = vmk.wrap(&new_kek, KeySlot::Password)?;

        self.store.set_meta_all(&[
            (meta_keys::KDF_SALT, new_salt.as_slice()),
            (meta_keys::KDF_PARAMS, &serde_json::to_vec(&params)?),
            (&wrapped_key(KeySlot::Password), rewrapped.as_bytes()),
        ])
    }

    /// Whether the platform slot is set up. Callable while locked -- this is
    /// metadata about the vault, not vault content, so the UI can decide
    /// whether to offer an "unlock with this Windows account" option before
    /// the user has typed anything.
    pub fn platform_protection_enabled(&self) -> Result<bool> {
        Ok(self.store.get_meta(meta_keys::PLATFORM_KEY_BLOB)?.is_some())
    }

    /// Enable the platform slot: unlock without the master password, using
    /// DPAPI to tie that ability to the current Windows user account.
    ///
    /// Requires the vault to already be unlocked *and* the current master
    /// password again. Re-confirming the password here mirrors
    /// [`Vault::change_password`]: enabling an alternate route into the vault
    /// is exactly the kind of action that deserves the same friction as
    /// changing the primary one, not less.
    ///
    /// DPAPI never sees the VMK. A fresh random key is generated, DPAPI
    /// protects *that*, and the VMK is wrapped under it through the same AEAD
    /// path every other slot uses (`crypto::keys`). If DPAPI's protection is
    /// ever weakened on some future Windows release, the VMK's own wrapping
    /// is still standing behind it.
    pub fn enable_platform_protection(
        &mut self,
        current_password: &Zeroizing<String>,
    ) -> Result<()> {
        self.state()?;

        let salt_bytes = self
            .store
            .get_meta(meta_keys::KDF_SALT)?
            .ok_or(Error::AuthenticationFailed)?;
        let salt: [u8; SALT_LEN] = salt_bytes
            .as_slice()
            .try_into()
            .map_err(|_| Error::AuthenticationFailed)?;
        let params: KdfParams = self
            .store
            .get_meta(meta_keys::KDF_PARAMS)?
            .ok_or(Error::AuthenticationFailed)
            .and_then(|b| serde_json::from_slice(&b).map_err(|_| Error::AuthenticationFailed))?;
        let wrapped_bytes = self
            .store
            .get_meta(&wrapped_key(KeySlot::Password))?
            .ok_or(Error::AuthenticationFailed)?;
        let wrapped = Sealed::from_bytes(wrapped_bytes).map_err(|_| Error::AuthenticationFailed)?;

        let kek = kdf::derive_kek(current_password, &salt, params)?;
        let vmk = VaultMasterKey::unwrap_from(&kek, &wrapped, KeySlot::Password)?;

        let platform_kek = SymmetricKey::generate()?;
        let platform_blob = platform::dpapi_protect(platform_kek.as_slice())?;
        let wrapped_platform = vmk.wrap(&platform_kek, KeySlot::Platform)?;

        self.store.set_meta_all(&[
            (meta_keys::PLATFORM_KEY_BLOB, &platform_blob),
            (&wrapped_key(KeySlot::Platform), wrapped_platform.as_bytes()),
        ])
    }

    /// Disable the platform slot. The password slot is untouched, so this can
    /// never be the operation that locks someone out (INV-007) -- there is
    /// nothing here that could fail in a way that also breaks the password.
    pub fn disable_platform_protection(&mut self) -> Result<()> {
        self.state()?;
        self.store.atomically(|store| {
            store.delete_meta(meta_keys::PLATFORM_KEY_BLOB)?;
            store.delete_meta(&wrapped_key(KeySlot::Platform))?;
            // A Hello gate with no platform slot behind it to gate is a
            // dangling setting, not a stronger one -- clear it along with the
            // slot it was protecting.
            store.delete_meta(meta_keys::HELLO_GATE_ENABLED)
        })
    }

    /// Whether unlocking via the platform slot requires the Windows Hello
    /// gate first (`platform::hello_verify`). Callable while locked, like
    /// [`Vault::platform_protection_enabled`] -- the UI needs this to decide
    /// what unlock button to show before anything is unlocked.
    pub fn hello_gate_enabled(&self) -> Result<bool> {
        Ok(self
            .store
            .get_meta(meta_keys::HELLO_GATE_ENABLED)?
            .is_some())
    }

    /// Whether the Windows Hello gate could be turned on right now. Requires
    /// the platform slot to already be enabled -- gating an unlock path that
    /// doesn't exist is not a meaningful setting.
    pub fn check_hello_gate_allowed(&self) -> Result<()> {
        self.state()?;
        if !self.platform_protection_enabled()? {
            return Err(Error::InvalidInput(
                "enable platform protection before adding the Windows Hello gate",
            ));
        }
        Ok(())
    }

    /// Turn on the Windows Hello gate, once `platform::hello_enroll` has
    /// succeeded. This does not change how the VMK is wrapped or unwrapped in
    /// any way; see `platform::hello`'s module doc for why not.
    ///
    /// Enrolling is the caller's step, not this method's, because it waits on
    /// a prompt the user may leave open. Holding the vault for that long would
    /// also hold up auto-lock.
    pub fn enable_hello_gate(&mut self) -> Result<()> {
        self.check_hello_gate_allowed()?;
        self.store.set_meta(meta_keys::HELLO_GATE_ENABLED, &[1u8])
    }

    /// Turn off the Windows Hello gate. The platform slot itself is
    /// untouched -- unlocking via DPAPI alone still works, exactly as if the
    /// gate had never been enabled. The caller removes the OS credential.
    pub fn disable_hello_gate(&mut self) -> Result<()> {
        self.state()?;
        self.store.delete_meta(meta_keys::HELLO_GATE_ENABLED)
    }

    /// Recover the VMK to hand to a new peer during pairing.
    ///
    /// Requires the current master password again, exactly like
    /// [`Vault::enable_platform_protection`] does for the same reason:
    /// handing your VMK to another device is at least as sensitive as
    /// opening a new local unlock route, so it gets at least as much
    /// friction. The VMK is not otherwise held anywhere in `UnlockedState`
    /// for the session -- only derived subkeys are -- so this is also the
    /// only place a whole VMK exists in memory outside of unlock itself.
    ///
    /// The caller (`sync::pairing`) seals this under a key derived from the
    /// pairing session, and only after the human has confirmed the SAS
    /// matches -- this method itself has no opinion on that; it is purely
    /// "prove you know the password, then here is the key."
    pub fn export_vmk_for_pairing(
        &self,
        current_password: &Zeroizing<String>,
    ) -> Result<VaultMasterKey> {
        self.state()?;

        let salt_bytes = self
            .store
            .get_meta(meta_keys::KDF_SALT)?
            .ok_or(Error::AuthenticationFailed)?;
        let salt: [u8; SALT_LEN] = salt_bytes
            .as_slice()
            .try_into()
            .map_err(|_| Error::AuthenticationFailed)?;
        let params: KdfParams = self
            .store
            .get_meta(meta_keys::KDF_PARAMS)?
            .ok_or(Error::AuthenticationFailed)
            .and_then(|b| serde_json::from_slice(&b).map_err(|_| Error::AuthenticationFailed))?;
        let wrapped_bytes = self
            .store
            .get_meta(&wrapped_key(KeySlot::Password))?
            .ok_or(Error::AuthenticationFailed)?;
        let wrapped = Sealed::from_bytes(wrapped_bytes).map_err(|_| Error::AuthenticationFailed)?;

        let kek = kdf::derive_kek(current_password, &salt, params)?;
        VaultMasterKey::unwrap_from(&kek, &wrapped, KeySlot::Password)
    }

    // --- trusted devices ------------------------------------------------------
    //
    // `fingerprint` here is always raw bytes, never `sync::Fingerprint` --
    // envryn-core's dependency graph runs storage -> vault -> sync, and a
    // typed dependency the other way would invert it. The Tauri shell and
    // `sync` itself convert to/from `sync::Fingerprint` at their own
    // boundary.

    /// Whether a peer may be added as a trusted device. Called before any key
    /// material is sent, so a refusal costs nothing.
    ///
    /// Pairing again with a known device is fine. A peer that presents a known
    /// device's id with a *different* key is not that device, and accepting it
    /// would silently take over the real one's entry.
    pub fn check_trusted_device(&self, device_id: &str, fingerprint: &[u8]) -> Result<()> {
        self.state()?;
        let plausible = (1..=64).contains(&device_id.len())
            && device_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !plausible {
            return Err(Error::InvalidInput("the other device sent an invalid id"));
        }
        let impostor = self
            .store
            .list_trusted_devices()?
            .iter()
            .any(|row| row.device_id == device_id && row.fingerprint != fingerprint);
        if impostor {
            return Err(Error::InvalidInput(
                "a different device is already paired under that id; remove it first",
            ));
        }
        Ok(())
    }

    /// Note that a sync with the device holding `fingerprint` just finished.
    pub fn mark_device_synced(&mut self, fingerprint: &[u8]) -> Result<()> {
        let wanted = hex_encode(fingerprint);
        let Some(mut device) = self
            .list_trusted_devices()?
            .into_iter()
            .find(|d| d.fingerprint_hex == wanted)
        else {
            return Ok(());
        };
        device.last_sync_ms = Some(now_ms());
        let sealed = seal_trusted_device(&device, &self.state()?.keys)?;
        self.store
            .update_trusted_device_sealed(&device.device_id, sealed.as_bytes())
    }

    /// Record a newly paired device. The caller has already completed
    /// pairing (SAS confirmed, VMK exchanged if this device was the
    /// receiver) -- this only records the relationship so future sync
    /// connections from `fingerprint` are accepted.
    pub fn add_trusted_device(
        &mut self,
        device_id: &str,
        fingerprint: &[u8],
        name: &str,
    ) -> Result<TrustedDevice> {
        self.check_trusted_device(device_id, fingerprint)?;
        let now = now_ms();
        // Pairing again keeps the name the user gave the device.
        let known = self
            .list_trusted_devices()?
            .into_iter()
            .find(|d| d.device_id == device_id);
        let device = TrustedDevice {
            device_id: device_id.to_string(),
            fingerprint_hex: hex_encode(fingerprint),
            name: known.map_or_else(|| name.to_string(), |d| d.name),
            paired_ms: now,
            last_sync_ms: None,
        };
        let sealed = seal_trusted_device(&device, &self.state()?.keys)?;
        self.store
            .insert_trusted_device(device_id, fingerprint, sealed.as_bytes(), now)?;
        Ok(device)
    }

    pub fn list_trusted_devices(&self) -> Result<Vec<TrustedDevice>> {
        let keys = &self.state()?.keys;
        let rows = self.store.list_trusted_devices()?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            // A device whose details are damaged is still trusted by the
            // transport, so it has to stay on the list where it can be revoked.
            let device =
                open_trusted_device(&row.device_id, &row.sealed, keys).unwrap_or_else(|_| {
                    TrustedDevice {
                        fingerprint_hex: hex_encode(&row.fingerprint),
                        name: "Unreadable device".to_string(),
                        device_id: row.device_id,
                        paired_ms: row.paired_ms,
                        last_sync_ms: None,
                    }
                });
            out.push(device);
        }
        Ok(out)
    }

    pub fn rename_trusted_device(&mut self, device_id: &str, name: &str) -> Result<TrustedDevice> {
        if name.len() > model::limits::MAX_NAME {
            return Err(Error::InvalidInput("device name is too long"));
        }
        let mut device = self
            .list_trusted_devices()?
            .into_iter()
            .find(|d| d.device_id == device_id)
            .ok_or(Error::NotFound)?;
        device.name = name.to_string();
        let sealed = seal_trusted_device(&device, &self.state()?.keys)?;
        self.store
            .update_trusted_device_sealed(device_id, sealed.as_bytes())?;
        Ok(device)
    }

    /// Revoke a device. The very next sync attempt from its fingerprint fails
    /// at the TLS handshake itself once the caller rebuilds
    /// `sync::transport::TrustedFingerprints` from the (now smaller) result
    /// of `Vault::trusted_fingerprints` -- see INV-104.
    pub fn revoke_trusted_device(&mut self, device_id: &str) -> Result<()> {
        self.state()?;
        self.store.revoke_trusted_device(device_id)
    }

    /// Every trusted fingerprint, for building `sync::transport`'s live
    /// verifier set. Requires the vault to be unlocked, even though the
    /// fingerprints themselves are unencrypted columns -- sync is something
    /// the user starts from inside the unlocked app, not a background
    /// listener that runs against a locked vault.
    pub fn trusted_fingerprints(&self) -> Result<Vec<Vec<u8>>> {
        self.state()?;
        self.store.list_trusted_fingerprints()
    }

    /// Unlock using the platform slot instead of the master password.
    ///
    /// Fails closed exactly like [`Vault::unlock`]: a missing slot, a DPAPI
    /// blob that belongs to a different Windows user account, and a tampered
    /// wrapped VMK are all indistinguishable `AuthenticationFailed` results.
    pub fn unlock_with_platform(&mut self) -> Result<()> {
        let stored_version = self
            .store
            .get_meta(meta_keys::CRYPTO_VERSION)?
            .ok_or(Error::VaultNotFound)?;
        let version = u32::from_le_bytes(
            stored_version
                .get(..4)
                .and_then(|b| b.try_into().ok())
                .ok_or(Error::AuthenticationFailed)?,
        );
        if version > CRYPTO_VERSION {
            return Err(Error::UnsupportedVersion {
                found: version,
                supported: CRYPTO_VERSION,
            });
        }

        let blob = self
            .store
            .get_meta(meta_keys::PLATFORM_KEY_BLOB)?
            .ok_or(Error::AuthenticationFailed)?;
        let recovered =
            platform::dpapi_unprotect(&blob).map_err(|_| Error::AuthenticationFailed)?;
        if recovered.len() != KEY_LEN {
            return Err(Error::AuthenticationFailed);
        }
        let mut kek_bytes = [0u8; KEY_LEN];
        kek_bytes.copy_from_slice(&recovered);
        let platform_kek = SymmetricKey::from_bytes(kek_bytes);

        let wrapped_bytes = self
            .store
            .get_meta(&wrapped_key(KeySlot::Platform))?
            .ok_or(Error::AuthenticationFailed)?;
        let wrapped = Sealed::from_bytes(wrapped_bytes).map_err(|_| Error::AuthenticationFailed)?;
        let vmk = VaultMasterKey::unwrap_from(&platform_kek, &wrapped, KeySlot::Platform)?;

        self.open_with_keys(VaultKeys::derive_from(&vmk)?)
    }

    /// See `storage::TOMBSTONE_RETENTION_MS`. A plain `DELETE` against
    /// already-validated tables, so a failure here is a real storage error
    /// (the same class `load_index` right after this would hit too) rather
    /// than something worth swallowing to let unlock limp on regardless.
    fn purge_expired_tombstones(&self) -> Result<()> {
        let cutoff = now_ms().saturating_sub(crate::storage::TOMBSTONE_RETENTION_MS);
        self.store.purge_expired_tombstones(cutoff)?;
        Ok(())
    }
}

fn wrapped_key(slot: KeySlot) -> String {
    format!("{}{}", meta_keys::WRAPPED_VMK, slot.as_str())
}

/// AAD binding a record's ciphertext to its identity and format version, so a
/// blob cannot be moved between rows or rolled back to an earlier format.
fn record_aad(id: SecretId, version: i64) -> Vec<u8> {
    format!("envryn/v1/record/{id}/{version}").into_bytes()
}

fn seal_record(record: &SecretRecord, keys: &VaultKeys, hlc: Hlc) -> Result<StoredRecord> {
    let plaintext = Zeroizing::new(serde_json::to_vec(record)?);
    let sealed = aead::seal(
        &keys.record,
        &plaintext,
        &record_aad(record.id, RECORD_VERSION),
    )?;

    let fingerprint = match record.payload.fingerprint_material() {
        Some(material) => Some(fingerprint::fingerprint(&keys.fingerprint, material)?),
        None => None,
    };

    Ok(StoredRecord {
        id: record.id,
        record_version: RECORD_VERSION,
        sealed: sealed.into_bytes(),
        fingerprint,
        created_ms: record.created_ms,
        hlc,
        deleted: false,
        // Ignored by `Store::insert`/`update` (see `StoredRecord`'s doc
        // comment) -- those methods derive the real vector themselves.
        version_vector: crate::storage::VersionVector::new(),
    })
}

fn open_record(stored: &StoredRecord, record_key: &SymmetricKey) -> Result<SecretRecord> {
    if stored.record_version > RECORD_VERSION {
        return Err(Error::UnsupportedVersion {
            found: stored.record_version as u32,
            supported: RECORD_VERSION as u32,
        });
    }
    let sealed = Sealed::from_bytes(stored.sealed.clone())?;
    let plaintext = aead::open(
        record_key,
        &sealed,
        &record_aad(stored.id, stored.record_version),
    )?;
    Ok(serde_json::from_slice(&plaintext)?)
}

/// AAD binding a trusted-device blob to the device id it belongs to, for the
/// same reason `record_aad` binds a secret to its row: without it, a
/// database write could move one device's sealed name onto another device's
/// row undetected.
fn trusted_device_aad(device_id: &str) -> Vec<u8> {
    format!("envryn/v1/trusted-device/{device_id}").into_bytes()
}

fn projects_aad() -> &'static [u8] {
    b"envryn/v1/projects"
}

fn seal_trusted_device(device: &TrustedDevice, keys: &VaultKeys) -> Result<Sealed> {
    let plaintext = Zeroizing::new(serde_json::to_vec(device)?);
    aead::seal(
        &keys.record,
        &plaintext,
        &trusted_device_aad(&device.device_id),
    )
}

fn open_trusted_device(
    device_id: &str,
    sealed_bytes: &[u8],
    keys: &VaultKeys,
) -> Result<TrustedDevice> {
    let sealed = Sealed::from_bytes(sealed_bytes.to_vec())?;
    let plaintext = aead::open(&keys.record, &sealed, &trusted_device_aad(device_id))?;
    Ok(serde_json::from_slice(&plaintext)?)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether two project names mean the same project. Case-insensitive for every
/// script, matching how the UI groups them.
fn same_project(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Decrypt every live row, returning how many could not be read alongside the
/// ones that could. Refusing to unlock because one row out of hundreds is
/// damaged would turn a small loss into a total one.
fn load_index(store: &Store, record_key: &SymmetricKey) -> Result<(Vec<SecretRecord>, usize)> {
    let (rows, mut unreadable) = store.list_readable()?;
    let mut index = Vec::with_capacity(rows.len());
    for stored in &rows {
        match open_record(stored, record_key) {
            Ok(record) => index.push(record),
            Err(_) => unreadable += 1,
        }
    }
    Ok((index, unreadable))
}

/// Summaries of the conflicts that can be read; one damaged entry must not
/// hide the rest.
fn summarise_conflicts(
    conflicts: Vec<ConflictRecord>,
    record_key: &SymmetricKey,
) -> Vec<ConflictSummary> {
    conflicts
        .into_iter()
        .filter_map(|c| {
            let mut record = open_record(&c.record, record_key).ok()?;
            let summary = record.summary();
            record.wipe();
            Some(ConflictSummary {
                conflict_id: c.conflict_id,
                record: summary,
            })
        })
        .collect()
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Convenience for building an API-key record in tests and simple callers.
pub fn api_key(name: &str, project: &str, environment: Environment, value: &str) -> NewSecret {
    NewSecret {
        name: name.to_string(),
        project: project.to_string(),
        environment,
        payload: SecretPayload::ApiKey {
            value: value.to_string(),
        },
        notes: None,
        tags: Vec::new(),
        provider: None,
        expires_ms: None,
    }
}
