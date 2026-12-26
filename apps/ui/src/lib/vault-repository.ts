import {
  typeFields,
  type Device,
  type Environment,
  type Project,
  type Secret,
  type SecretType,
} from "./envryn-data";
import * as ipc from "./ipc";

export type CreateSecretInput = Omit<Secret, "id" | "created" | "updated"> & {
  /** Only meaningful when `type` is "Custom". */
  customFields?: { label: string; value: string }[];
  payload?: ipc.SecretPayload;
};
export type UpdateSecretInput = Partial<CreateSecretInput>;

/**
 * Persistence contract for the vault UI.
 *
 * Implemented against the Rust core over Tauri IPC. There is deliberately no
 * mock implementation any more: a vault UI that appears to work without a
 * vault behind it is a way for someone to enter real credentials into nothing.
 * Outside Tauri, every call fails loudly.
 */
export interface VaultRepository {
  listSecrets(): Promise<Secret[]>;
  searchSecrets(query: string): Promise<Secret[]>;
  /** The one value worth pasting somewhere, e.g. a database's password. */
  revealSecret(id: string): Promise<string>;
  revealSecretRecord(id: string): Promise<ipc.SecretRecord>;
  listDevices(): Promise<Device[]>;
  listProjects(): Promise<Project[]>;
  createProject(name: string): Promise<Project>;
  renameProject(name: string, newName: string): Promise<Project>;
  /** Delete a project and every secret in it; resolves to how many secrets were removed. */
  deleteProject(name: string): Promise<number>;
  renameDevice(deviceId: string, name: string): Promise<Device>;
  revokeDevice(deviceId: string): Promise<void>;
  createSecret(input: CreateSecretInput): Promise<Secret>;
  updateSecret(id: string, input: UpdateSecretInput): Promise<Secret>;
  deleteSecret(id: string): Promise<void>;
  duplicatesOf(id: string): Promise<string[]>;
}

// --- Mapping between the Rust model and the UI's display shape --------------
// The UI uses human-readable labels ("API Key"); Rust uses variant names
// ("ApiKey"). Both mappings live here so the boundary is one file.

export const KIND_TO_TYPE: Record<ipc.SecretKind, SecretType> = {
  ApiKey: "API Key",
  Token: "Token",
  EnvVar: "Environment",
  Database: "Database",
  Ssh: "SSH",
  OAuth: "OAuth",
  Webhook: "Webhook",
  Note: "Note",
  Custom: "Custom",
};

const TYPE_TO_KIND: Record<SecretType, ipc.SecretKind> = {
  "API Key": "ApiKey",
  Token: "Token",
  Environment: "EnvVar",
  Database: "Database",
  SSH: "Ssh",
  OAuth: "OAuth",
  Webhook: "Webhook",
  Note: "Note",
  Custom: "Custom",
};

export const toUiEnvironment = (env: ipc.RustEnvironment): Environment =>
  env === "Unassigned" ? "—" : env;

const toRustEnvironment = (env: Environment): ipc.RustEnvironment =>
  env === "—" ? "Unassigned" : env;

/**
 * Build a payload from the UI's single `value` string.
 *
 * A Database value may be a whole connection URL, as in an imported
 * `DATABASE_URL`. It is stored as it is: splitting it would drop the scheme and
 * options, and the app that needs it wants the original back.
 * [`payloadFields`] knows to show it whole.
 *
 * `EnvVar`'s `key` (the variable name itself, e.g. `DATABASE_URL`) is distinct
 * from the vault's display `name` in principle, but the form collects only one
 * name field -- so it doubles as both, which is exactly right for a `.env`
 * import (`EnvImportModal.tsx`), where the variable name *is* the only name
 * there is.
 *
 * `Custom` is genuinely multi-field (`SecretPayload`'s `fields: {label,
 * value}[]`) -- `customFields` carries that when the caller already has
 * labeled pairs (the Custom type's field editor in `SecretForm.tsx`); without
 * it a Custom secret becomes one field named "Value". Every supported UI type
 * maps to its native structured Rust payload.
 */
export function buildSecretPayload(
  type: SecretType,
  value: string,
  name: string,
  fields: Record<string, string> = {},
  customFields?: { label: string; value: string }[],
): ipc.SecretPayload {
  const kind = TYPE_TO_KIND[type];
  switch (kind) {
    case "ApiKey":
      return { kind: "ApiKey", value };
    case "Token":
      return { kind: "Token", value };
    case "EnvVar":
      return { kind: "EnvVar", key: fields["Variable Name"]?.trim() || name, value };
    case "Database":
      return {
        kind: "Database",
        host: fields["Host"]?.trim() ?? "",
        port: Number.parseInt(fields["Port"] ?? "", 10) || 5432,
        database: fields["Database"]?.trim() ?? "",
        username: fields["Username"]?.trim() ?? "",
        password: value,
      };
    case "Ssh":
      return {
        kind: "Ssh",
        private_key: value,
        // Not trimmed: a space can be part of a passphrase.
        passphrase: fields["Passphrase"] || null,
        host: fields["Host"]?.trim() || null,
        username: fields["Username"]?.trim() || null,
      };
    case "OAuth":
      return {
        kind: "OAuth",
        client_id: fields["Client ID"]?.trim() ?? "",
        client_secret: value,
      };
    case "Webhook":
      return {
        kind: "Webhook",
        endpoint: fields["Endpoint"]?.trim() ?? "",
        secret: value,
      };
    case "Custom":
      return {
        kind: "Custom",
        fields:
          customFields && customFields.length > 0 ? customFields : [{ label: "Value", value }],
      };
    case "Note":
      return { kind: "Note", body: value };
    default:
      return { kind: "Note", body: value };
  }
}

export function payloadPrimaryValue(payload: ipc.SecretPayload): string {
  switch (payload.kind) {
    case "ApiKey":
    case "Token":
    case "EnvVar":
      return payload.value;
    case "Database":
      return payload.password;
    case "Ssh":
      return payload.private_key;
    case "OAuth":
      return payload.client_secret;
    case "Webhook":
      return payload.secret;
    case "Note":
      return payload.body;
    case "Custom":
      return payload.fields[0]?.value ?? "";
  }
}

export function payloadEditableFields(payload: ipc.SecretPayload): Record<string, string> {
  switch (payload.kind) {
    case "ApiKey":
    case "Token":
    case "Note":
      return {};
    case "Custom":
      return Object.fromEntries(payload.fields.map((field) => [field.label, field.value]));
    case "EnvVar":
      return { "Variable Name": payload.key };
    case "Database":
      return {
        Host: payload.host,
        Port: String(payload.port),
        Database: payload.database,
        Username: payload.username,
      };
    case "Ssh":
      return {
        Host: payload.host ?? "",
        Username: payload.username ?? "",
        Passphrase: payload.passphrase ?? "",
      };
    case "OAuth":
      return { "Client ID": payload.client_id };
    case "Webhook":
      return { Endpoint: payload.endpoint };
  }
}

/**
 * What "Copy" puts on the clipboard: the value a form or a config file asks
 * for. Everything else in the record has its own copy button once revealed.
 *
 * Used only on an explicit copy, never in a list.
 */
export function payloadToCopy(payload: ipc.SecretPayload): string {
  if (payload.kind === "Custom" && payload.fields.length > 1) {
    return payload.fields.map((f) => `${f.label}: ${f.value}`).join("\n");
  }
  return payloadPrimaryValue(payload);
}

export interface PayloadField {
  label: string;
  value: string;
}

/**
 * Every stored part of a payload, main value first, leaving out empty ones.
 *
 * Used only after an explicit reveal, never in a list.
 */
export function payloadFields(payload: ipc.SecretPayload): PayloadField[] {
  const fields = (): PayloadField[] => {
    switch (payload.kind) {
      case "ApiKey":
      case "Token":
        return [{ label: "Value", value: payload.value }];
      case "EnvVar":
        return [
          { label: "Value", value: payload.value },
          { label: "Variable name", value: payload.key },
        ];
      case "Note":
        return [{ label: "Note", value: payload.body }];
      case "Database": {
        // No host usually means the value is a whole connection URL.
        if (!payload.host) {
          return [
            { label: "Value", value: payload.password },
            { label: "Database", value: payload.database },
            { label: "Username", value: payload.username },
          ];
        }
        const user = payload.username ? `${payload.username}@` : "";
        const database = payload.database ? `/${payload.database}` : "";
        return [
          { label: "Password", value: payload.password },
          { label: "Connection", value: `${user}${payload.host}:${payload.port}${database}` },
        ];
      }
      case "Ssh":
        return [
          { label: "Private key", value: payload.private_key },
          { label: "Host", value: payload.host ?? "" },
          { label: "Username", value: payload.username ?? "" },
          { label: "Passphrase", value: payload.passphrase ?? "" },
        ];
      case "OAuth":
        return [
          { label: "Client secret", value: payload.client_secret },
          { label: "Client ID", value: payload.client_id },
        ];
      case "Webhook":
        return [
          { label: "Signing secret", value: payload.secret },
          { label: "Endpoint", value: payload.endpoint },
        ];
      case "Custom":
        return payload.fields;
    }
  };
  return fields().filter((field) => field.value !== "");
}

/**
 * What a payload holds that another type has no place for, by label.
 *
 * Changing the type of a saved secret drops these, so the form says which.
 */
export function fieldsLostByChangingType(payload: ipc.SecretPayload, type: SecretType): string[] {
  if (type === "Custom" || type === KIND_TO_TYPE[payload.kind]) return [];
  const kept = new Set(typeFields[type] ?? []);
  // Only the first custom field carries over, as the value.
  const extra =
    payload.kind === "Custom"
      ? payload.fields.slice(1).map((field) => [field.label, field.value] as const)
      : Object.entries(payloadEditableFields(payload));
  return extra.filter(([label, value]) => value && !kept.has(label)).map(([label]) => label);
}

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function relative(ms: number): string {
  const diff = ms - Date.now();
  const days = Math.round(diff / 86_400_000);
  if (Math.abs(days) >= 365) return RELATIVE.format(Math.trunc(days / 365), "year");
  if (Math.abs(days) >= 30) return RELATIVE.format(Math.trunc(days / 30), "month");
  if (Math.abs(days) >= 1) return RELATIVE.format(days, "day");
  const hours = Math.round(diff / 3_600_000);
  if (Math.abs(hours) >= 1) return RELATIVE.format(hours, "hour");
  const minutes = Math.round(diff / 60_000);
  if (Math.abs(minutes) >= 1) return RELATIVE.format(minutes, "minute");
  return "Just now";
}

const ABSOLUTE = new Intl.DateTimeFormat("en", {
  year: "numeric",
  month: "long",
  day: "numeric",
});

/**
 * Map a summary into the UI's Secret shape.
 *
 * `value` is deliberately the empty string. A summary carries no secret
 * material -- that is the point of the type on the Rust side, and dropping a
 * placeholder in here would quietly undo it. Call `revealSecret` for a value.
 */
function toSecret(summary: ipc.SecretSummary): Secret {
  return {
    id: summary.id,
    name: summary.name,
    type: KIND_TO_TYPE[summary.kind],
    project: summary.project,
    environment: toUiEnvironment(summary.environment),
    updated: relative(summary.updated_ms),
    updatedMs: summary.updated_ms,
    hasNotes: summary.has_notes,
    created: ABSOLUTE.format(new Date(summary.created_ms)),
    // Older environment imports automatically added a permanent `imported`
    // tag to every entry. It was provenance noise rather than a user-chosen
    // category, so do not keep surfacing that legacy implementation detail.
    tags: summary.tags.filter((tag) => tag.toLowerCase() !== "imported"),
    ...(summary.provider ? { provider: summary.provider } : {}),
    value: "",
    expiresMs: summary.expires_ms,
  };
}

// --- Expiry helpers ---------------------------------------------------------
// Expiry is stored as Unix milliseconds. The UI collects a calendar day and
// treats the credential as valid through the end of that local day, so a
// secret marked to expire "today" is not already flagged expired at midnight.

/** `YYYY-MM-DD` (local) -> end-of-day Unix ms, or `null` for an empty input. */
export function dateInputToMs(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const ms = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** Unix ms -> `YYYY-MM-DD` (local), for populating a date input. */
export function msToDateInput(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type ExpiryTone = "expired" | "soon" | "ok";

export interface ExpiryInfo {
  /** Short human label, e.g. "Expired", "Expires today", "Expires in 5 days". */
  label: string;
  /** Full calendar date, e.g. "March 3, 2026". */
  date: string;
  tone: ExpiryTone;
  /** Calendar days until the day it expires; negative once that day is past. */
  days: number;
}

/** Local days between two moments. Rounded, because a day can be 23 or 25 hours long. */
function calendarDays(from: number, to: number): number {
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  return Math.round((midnight(to) - midnight(from)) / 86_400_000);
}

/** Describe an expiry timestamp for display, or `null` when there is none. */
export function expiryInfo(ms: number | null | undefined): ExpiryInfo | null {
  if (ms == null) return null;
  const now = Date.now();
  const date = ABSOLUTE.format(new Date(ms));
  const days = calendarDays(now, ms);
  if (ms < now) return { label: "Expired", date, tone: "expired", days };
  if (days === 0) return { label: "Expires today", date, tone: "soon", days };
  if (days <= 14) {
    return { label: `Expires in ${days} day${days === 1 ? "" : "s"}`, date, tone: "soon", days };
  }
  return { label: `Expires ${date}`, date, tone: "ok", days };
}

/**
 * Colon-separated uppercase hex, matching the format
 * `sync::identity::Fingerprint::to_display_string` produces on the Rust
 * side (and what earlier UI mockups already assumed).
 */
function toDisplayFingerprint(hex: string): string {
  return (hex.match(/.{1,2}/g) ?? [hex]).join(":").toUpperCase();
}

/**
 * Map a trusted-device record into the UI's display shape.
 *
 * `status` is always "Trusted" here -- this call does not check whether the
 * device is currently reachable on the LAN (that needs a several-second mDNS
 * browse, `ipc.discoveryBrowse`, which the devices list should not block on).
 * "Trusted" is still accurate: it is the vault's approval state, independent
 * of whether the device happens to be online right now. `sync.tsx` layers
 * live reachability on top via a separate browse when the user asks to sync.
 */
function toDevice(device: ipc.TrustedDevice): Device {
  const named = device.name !== device.device_id;
  return {
    id: device.device_id,
    name: named
      ? device.name
      : `Unnamed device ${device.fingerprint_hex.slice(0, 4).toUpperCase()}`,
    named,
    status: "Trusted",
    lastSync: device.last_sync_ms ? relative(device.last_sync_ms) : "Never",
    fingerprint: toDisplayFingerprint(device.fingerprint_hex),
    deviceId: device.device_id,
    added: ABSOLUTE.format(new Date(device.paired_ms)),
  };
}

function toProject(project: ipc.VaultProject): Project {
  return { id: project.id, name: project.name, environments: [] };
}

function requireTauri(): void {
  if (!ipc.isTauri()) {
    throw new ipc.IpcError(
      "internal",
      "Envryn's vault is unavailable. Run the desktop application rather than a browser.",
    );
  }
}

export const tauriVaultRepository: VaultRepository = {
  async listSecrets() {
    requireTauri();
    return (await ipc.secretList()).map(toSecret);
  },

  async searchSecrets(query) {
    requireTauri();
    return (await ipc.secretSearch(query)).map(toSecret);
  },

  async revealSecret(id) {
    requireTauri();
    const record = await ipc.secretReveal(id);
    return payloadToCopy(record.payload);
  },

  async revealSecretRecord(id) {
    requireTauri();
    return ipc.secretReveal(id);
  },

  async listDevices() {
    requireTauri();
    return (await ipc.trustedDeviceList()).map(toDevice);
  },

  async listProjects() {
    requireTauri();
    return (await ipc.projectList()).map(toProject);
  },

  async createProject(name) {
    requireTauri();
    return toProject(await ipc.projectCreate(name));
  },

  async renameProject(name, newName) {
    requireTauri();
    return toProject(await ipc.projectRename(name, newName));
  },

  async deleteProject(name) {
    requireTauri();
    return ipc.projectDelete(name);
  },

  async renameDevice(deviceId, name) {
    requireTauri();
    return toDevice(await ipc.trustedDeviceRename(deviceId, name));
  },

  async revokeDevice(deviceId) {
    requireTauri();
    await ipc.trustedDeviceRevoke(deviceId);
  },

  async createSecret(input) {
    requireTauri();
    const summary = await ipc.secretCreate({
      name: input.name,
      project: input.project,
      environment: toRustEnvironment(input.environment),
      payload:
        input.payload ??
        buildSecretPayload(input.type, input.value, input.name, {}, input.customFields),
      notes: input.notes?.trim() ? input.notes : null,
      tags: input.tags ?? [],
      provider: input.provider?.trim() || null,
      expires_ms: input.expiresMs ?? null,
    });
    return toSecret(summary);
  },

  async updateSecret(id, input) {
    requireTauri();
    const update: ipc.SecretUpdate = {};
    if (input.name !== undefined) update.name = input.name;
    if (input.project !== undefined) update.project = input.project;
    if (input.environment !== undefined) {
      update.environment = toRustEnvironment(input.environment);
    }
    if (input.payload !== undefined) update.payload = input.payload;
    else if (input.value !== undefined && input.type !== undefined) {
      update.payload = buildSecretPayload(
        input.type,
        input.value,
        input.name ?? "",
        {},
        input.customFields,
      );
    }
    if (input.notes !== undefined) update.notes = input.notes;
    if (input.tags !== undefined) update.tags = input.tags;
    if (input.provider !== undefined) update.provider = input.provider.trim() || null;
    // `null` clears the expiry, a number sets it, `undefined` leaves it alone --
    // matching SecretUpdate.expires_ms's Some(None)/Some(Some)/None semantics.
    if (input.expiresMs !== undefined) update.expires_ms = input.expiresMs;

    return toSecret(await ipc.secretUpdate(id, update));
  },

  async deleteSecret(id) {
    requireTauri();
    await ipc.secretDelete(id);
  },

  async duplicatesOf(id) {
    requireTauri();
    return ipc.secretDuplicates(id);
  },
};
