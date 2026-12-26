import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import {
  expiryInfo,
  fieldsLostByChangingType,
  payloadFields,
  payloadToCopy,
  tauriVaultRepository,
  toUiEnvironment,
  KIND_TO_TYPE,
} from "./vault-repository";
import type { SecretPayload, SecretSummary, TrustedDevice } from "@envryn/contract";

const isTauri = vi.fn(() => true);
const secretCreate = vi.fn();
const secretUpdate = vi.fn();
const secretList = vi.fn();
const secretReveal = vi.fn();
const trustedDeviceList = vi.fn();

vi.mock("./ipc", async () => {
  const actual = await vi.importActual<typeof import("./ipc")>("./ipc");
  return {
    ...actual,
    isTauri: () => isTauri(),
    secretCreate: (...args: unknown[]) => secretCreate(...args),
    secretUpdate: (...args: unknown[]) => secretUpdate(...args),
    secretList: (...args: unknown[]) => secretList(...args),
    secretReveal: (...args: unknown[]) => secretReveal(...args),
    trustedDeviceList: (...args: unknown[]) => trustedDeviceList(...args),
  };
});

beforeEach(() => {
  isTauri.mockReturnValue(true);
  secretCreate.mockReset();
  secretUpdate.mockReset();
  secretList.mockReset();
  secretReveal.mockReset();
  trustedDeviceList.mockReset();
});

// --- payloadToCopy: pure, exported, one real credential shape at a time --

describe("payloadToCopy", () => {
  it("shows the raw value for ApiKey, Token, and EnvVar", () => {
    expect(payloadToCopy({ kind: "ApiKey", value: "sk-live-abc" })).toBe("sk-live-abc");
    expect(payloadToCopy({ kind: "Token", value: "ghp_abc" })).toBe("ghp_abc");
    expect(payloadToCopy({ kind: "EnvVar", key: "DATABASE_URL", value: "abc" })).toBe("abc");
  });

  it("shows the note body for Note", () => {
    expect(payloadToCopy({ kind: "Note", body: "call mom" })).toBe("call mom");
  });

  it("copies the password for Database", () => {
    const payload: SecretPayload = {
      kind: "Database",
      host: "db.example.com",
      port: 5432,
      database: "prod",
      username: "admin",
      password: "hunter2",
    };
    expect(payloadToCopy(payload)).toBe("hunter2");
    expect(payloadFields(payload)).toEqual([
      { label: "Password", value: "hunter2" },
      { label: "Connection", value: "admin@db.example.com:5432/prod" },
    ]);
  });

  it("shows an imported connection URL whole", () => {
    const url = "postgres://user:pass@host/db?sslmode=require";
    const payload: SecretPayload = {
      kind: "Database",
      host: "",
      port: 5432,
      database: "",
      username: "",
      password: url,
    };
    expect(payloadToCopy(payload)).toBe(url);
    expect(payloadFields(payload)).toEqual([{ label: "Value", value: url }]);
  });

  it("shows the private key for Ssh", () => {
    const payload: SecretPayload = {
      kind: "Ssh",
      private_key: "-----BEGIN KEY-----",
      passphrase: null,
      host: null,
      username: null,
    };
    expect(payloadToCopy(payload)).toBe("-----BEGIN KEY-----");
  });

  it("shows the client secret for OAuth", () => {
    expect(payloadToCopy({ kind: "OAuth", client_id: "id", client_secret: "shh" })).toBe("shh");
  });

  it("shows the signing secret for Webhook", () => {
    expect(payloadToCopy({ kind: "Webhook", endpoint: "https://x", secret: "whsec_abc" })).toBe(
      "whsec_abc",
    );
  });

  it("joins every field as label: value for Custom", () => {
    const payload: SecretPayload = {
      kind: "Custom",
      fields: [
        { label: "Host", value: "1.2.3.4" },
        { label: "Port", value: "22" },
      ],
    };
    expect(payloadToCopy(payload)).toBe("Host: 1.2.3.4\nPort: 22");
  });
});

describe("payloadFields", () => {
  it("shows every stored part and leaves out empty ones", () => {
    expect(
      payloadFields({
        kind: "Ssh",
        private_key: "key",
        passphrase: "open sesame",
        host: null,
        username: "deploy",
      }),
    ).toEqual([
      { label: "Private key", value: "key" },
      { label: "Username", value: "deploy" },
      { label: "Passphrase", value: "open sesame" },
    ]);
  });
});

describe("fieldsLostByChangingType", () => {
  const ssh: SecretPayload = {
    kind: "Ssh",
    private_key: "key",
    passphrase: "p",
    host: "h",
    username: null,
  };
  it("names filled-in fields the new type has no place for", () => {
    expect(fieldsLostByChangingType(ssh, "Database")).toEqual(["Passphrase"]);
    expect(fieldsLostByChangingType(ssh, "Token")).toEqual(["Host", "Passphrase"]);
  });
  it("loses nothing when the type stays or becomes Custom", () => {
    expect(fieldsLostByChangingType(ssh, "SSH")).toEqual([]);
    expect(fieldsLostByChangingType(ssh, "Custom")).toEqual([]);
  });
});

describe("expiryInfo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 15, 9, 0));
  });
  afterEach(() => vi.useRealTimers());

  it("counts calendar days, not blocks of 24 hours", () => {
    expect(expiryInfo(new Date(2026, 5, 15, 23, 59).getTime())?.days).toBe(0);
    expect(expiryInfo(new Date(2026, 5, 16, 0, 1).getTime())?.days).toBe(1);
  });
  it("is expired from the moment it passes", () => {
    expect(expiryInfo(new Date(2026, 5, 15, 8, 59).getTime())?.tone).toBe("expired");
  });
  it("is null when there is no expiry", () => {
    expect(expiryInfo(null)).toBeNull();
  });
});

// --- toUiEnvironment: pure, exported ----------------------------------------

describe("toUiEnvironment", () => {
  it("maps Unassigned to the display dash", () => {
    expect(toUiEnvironment("Unassigned")).toBe("—");
  });

  it("passes real environments through unchanged", () => {
    expect(toUiEnvironment("Development")).toBe("Development");
    expect(toUiEnvironment("Staging")).toBe("Staging");
    expect(toUiEnvironment("Production")).toBe("Production");
  });
});

describe("KIND_TO_TYPE", () => {
  it("covers every SecretKind with a real display label", () => {
    expect(Object.keys(KIND_TO_TYPE).sort()).toEqual(
      ["ApiKey", "Custom", "Database", "EnvVar", "Note", "OAuth", "Ssh", "Token", "Webhook"].sort(),
    );
  });
});

// --- createSecret: exercises the typed payload branches. ---------------------

function fakeSummary(overrides: Partial<SecretSummary> = {}): SecretSummary {
  return {
    id: "id-1",
    name: "OPENAI_API_KEY",
    kind: "ApiKey",
    project: "Rescripto",
    environment: "Development",
    provider: null,
    tags: [],
    has_notes: false,
    created_ms: Date.now(),
    updated_ms: Date.now(),
    rotated_ms: null,
    expires_ms: null,
    ...overrides,
  };
}

describe("tauriVaultRepository.createSecret", () => {
  it("sends an ApiKey payload for an API Key type", async () => {
    secretCreate.mockResolvedValue(fakeSummary());
    await tauriVaultRepository.createSecret({
      name: "OPENAI_API_KEY",
      type: "API Key",
      project: "Rescripto",
      environment: "Development",
      value: "sk-abc",
    } as never);

    expect(secretCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { kind: "ApiKey", value: "sk-abc" } }),
    );
  });

  it("sends a Custom payload with the given fields when the type is Custom and fields are supplied", async () => {
    secretCreate.mockResolvedValue(fakeSummary({ kind: "Custom" }));
    await tauriVaultRepository.createSecret({
      name: "Server config",
      type: "Custom",
      project: "",
      environment: "—",
      value: "unused",
      customFields: [{ label: "Host", value: "1.2.3.4" }],
    } as never);

    expect(secretCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { kind: "Custom", fields: [{ label: "Host", value: "1.2.3.4" }] },
      }),
    );
  });

  it("falls back to a single Value field for Custom with no fields supplied", async () => {
    secretCreate.mockResolvedValue(fakeSummary({ kind: "Custom" }));
    await tauriVaultRepository.createSecret({
      name: "Server config",
      type: "Custom",
      project: "",
      environment: "—",
      value: "just one value",
    } as never);

    expect(secretCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { kind: "Custom", fields: [{ label: "Value", value: "just one value" }] },
      }),
    );
  });

  it("stores a Database-typed value as a structured database payload", async () => {
    secretCreate.mockResolvedValue(fakeSummary({ kind: "Database" }));
    await tauriVaultRepository.createSecret({
      name: "Prod DB",
      type: "Database",
      project: "",
      environment: "—",
      value: "postgres://user:pass@host/db",
    } as never);

    expect(secretCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: {
          kind: "Database",
          host: "",
          port: 5432,
          database: "",
          username: "",
          password: "postgres://user:pass@host/db",
        },
      }),
    );
  });

  it("maps the UI dash environment to Unassigned for the Rust side", async () => {
    secretCreate.mockResolvedValue(fakeSummary());
    await tauriVaultRepository.createSecret({
      name: "x",
      type: "API Key",
      project: "",
      environment: "—",
      value: "v",
    } as never);

    expect(secretCreate).toHaveBeenCalledWith(
      expect.objectContaining({ environment: "Unassigned" }),
    );
  });

  it("maps the returned summary back into the UI's Secret shape with an empty value", async () => {
    secretCreate.mockResolvedValue(
      fakeSummary({ name: "OPENAI_API_KEY", provider: "OpenAI", tags: ["prod"] }),
    );
    const secret = await tauriVaultRepository.createSecret({
      name: "OPENAI_API_KEY",
      type: "API Key",
      project: "Rescripto",
      environment: "Development",
      value: "sk-abc",
    } as never);

    expect(secret.name).toBe("OPENAI_API_KEY");
    expect(secret.provider).toBe("OpenAI");
    expect(secret.tags).toEqual(["prod"]);
    // A summary never carries secret material -- this must always be "".
    expect(secret.value).toBe("");
  });

  it("does not surface legacy auto-generated imported tags", async () => {
    secretCreate.mockResolvedValue(fakeSummary({ tags: ["imported", "work", "IMPORTED"] }));
    const secret = await tauriVaultRepository.createSecret({
      name: "KEY",
      type: "API Key",
      project: "App",
      environment: "Development",
      value: "value",
    } as never);
    expect(secret.tags).toEqual(["work"]);
  });

  it("throws without ever calling the Rust core when Tauri is unavailable", async () => {
    isTauri.mockReturnValue(false);
    await expect(
      tauriVaultRepository.createSecret({
        name: "x",
        type: "API Key",
        project: "",
        environment: "—",
        value: "v",
      } as never),
    ).rejects.toThrow();
    expect(secretCreate).not.toHaveBeenCalled();
  });
});

describe("tauriVaultRepository.listSecrets", () => {
  it("maps every summary in the list through the same Secret shape", async () => {
    secretList.mockResolvedValue([
      fakeSummary({ id: "a" }),
      fakeSummary({ id: "b", kind: "Database" }),
    ]);
    const secrets = await tauriVaultRepository.listSecrets();
    expect(secrets.map((s) => s.id)).toEqual(["a", "b"]);
    expect(secrets[1]?.type).toBe("Database");
  });
});

describe("tauriVaultRepository.updateSecret", () => {
  it("persists every editable metadata field and a structured payload", async () => {
    secretUpdate.mockResolvedValue(
      fakeSummary({
        name: "Production database",
        kind: "Database",
        project: "Storefront",
        environment: "Production",
        provider: "PostgreSQL",
        tags: ["backend"],
        has_notes: true,
      }),
    );
    const payload: SecretPayload = {
      kind: "Database",
      host: "db.internal",
      port: 5432,
      database: "store",
      username: "envryn",
      password: "updated-password",
    };

    const updated = await tauriVaultRepository.updateSecret("id-1", {
      name: "Production database",
      project: "Storefront",
      environment: "Production",
      type: "Database",
      provider: "PostgreSQL",
      notes: "Rotate quarterly",
      tags: ["backend"],
      payload,
    });

    expect(secretUpdate).toHaveBeenCalledWith("id-1", {
      name: "Production database",
      project: "Storefront",
      environment: "Production",
      payload,
      provider: "PostgreSQL",
      notes: "Rotate quarterly",
      tags: ["backend"],
    });
    expect(updated.environment).toBe("Production");
    expect(updated.project).toBe("Storefront");
    expect(updated.provider).toBe("PostgreSQL");
  });
});

describe("tauriVaultRepository.revealSecret", () => {
  it("returns the displayable text for the revealed payload", async () => {
    secretReveal.mockResolvedValue({
      payload: { kind: "ApiKey", value: "sk-live-real" },
    });
    const value = await tauriVaultRepository.revealSecret("id-1");
    expect(value).toBe("sk-live-real");
  });
});

describe("tauriVaultRepository.listDevices", () => {
  it("never shows the raw id of a device nobody has named", async () => {
    const id = "01a2b13e-439e-7000-bde9-d4aab1b7c001";
    const device = { device_id: id, fingerprint_hex: "3f9acd34", paired_ms: 0, last_sync_ms: null };
    trustedDeviceList.mockResolvedValue([
      { ...device, name: id },
      { ...device, name: "Work laptop" },
    ]);
    const devices = await tauriVaultRepository.listDevices();
    expect(devices.map((d) => [d.name, d.named])).toEqual([
      ["Unnamed device 3F9A", false],
      ["Work laptop", true],
    ]);
  });

  it("formats the fingerprint as colon-separated uppercase hex", async () => {
    const device: TrustedDevice = {
      device_id: "dev-1",
      fingerprint_hex: "ab12cd34",
      name: "My Laptop",
      paired_ms: Date.now(),
      last_sync_ms: null,
    };
    trustedDeviceList.mockResolvedValue([device]);
    const devices = await tauriVaultRepository.listDevices();
    expect(devices[0]?.fingerprint).toBe("AB:12:CD:34");
    expect(devices[0]?.lastSync).toBe("Never");
    expect(devices[0]?.status).toBe("Trusted");
  });
});
