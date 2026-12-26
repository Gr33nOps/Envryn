import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

/**
 * Captures the product images used on the website in `site/`.
 *
 * Every name and value here is made up. The app's own interface is real; only
 * the Tauri commands behind it are answered with this demo data.
 */
const now = Date.now();
const DAY = 86_400_000;

function secret(
  id: string,
  name: string,
  kind: string,
  project: string,
  environment: string,
  provider: string | null,
  tag: string,
  age: number,
  expires: number | null = null,
) {
  return {
    id,
    name,
    kind,
    project,
    environment,
    provider,
    tags: [tag],
    has_notes: id === "db",
    created_ms: now - age - DAY,
    updated_ms: now - age,
    rotated_ms: null,
    expires_ms: expires,
  };
}

const secrets = [
  secret(
    "stripe",
    "STRIPE_SECRET_KEY",
    "ApiKey",
    "Bakery Shop",
    "Production",
    "Stripe",
    "billing",
    8 * 60_000,
  ),
  secret(
    "db",
    "DATABASE_URL",
    "Database",
    "Bakery Shop",
    "Production",
    "PostgreSQL",
    "primary",
    2 * 3_600_000,
  ),
  secret("openai", "OPENAI_API_KEY", "ApiKey", "Recipe Bot", "Development", "OpenAI", "local", DAY),
  secret(
    "github",
    "GITHUB_TOKEN",
    "Token",
    "Recipe Bot",
    "Development",
    "GitHub",
    "ci",
    2 * DAY,
    now + 5 * DAY,
  ),
  secret("ssh", "Shop server", "Ssh", "Bakery Shop", "Production", null, "deploy", 4 * DAY),
  secret("redis", "REDIS_URL", "EnvVar", "Bakery Shop", "Staging", "Redis", "cache", 6 * DAY),
  secret(
    "slack",
    "SLACK_WEBHOOK_URL",
    "Webhook",
    "Recipe Bot",
    "Production",
    "Slack",
    "alerts",
    9 * DAY,
  ),
  secret(
    "note",
    "Registrar recovery codes",
    "Note",
    "Personal",
    "Development",
    null,
    "domains",
    20 * DAY,
  ),
];

const record = {
  ...secrets[1],
  payload: {
    kind: "Database",
    host: "db.bakery.example",
    port: 5432,
    database: "shop",
    username: "shop_app",
    password: "made-up-password",
  },
  notes: "Read replica is on port 5433.",
};

async function installRuntime(page: Page, unlocked: boolean) {
  await page.addInitScript(
    ({ secrets, record, unlocked, timestamp }) => {
      let next = 1;
      const callbacks = new Map<number, (...args: unknown[]) => unknown>();
      const listeners = new Map<string, number[]>();
      const answers: Record<string, unknown> = {
        vault_status: {
          exists: unlocked,
          unlocked,
          platform_protection_available: true,
          platform_protection_enabled: true,
          hello_gate_available: true,
          hello_gate_enabled: false,
          unreadable_records: 0,
        },
        secret_list: secrets,
        secret_reveal: record,
        secret_duplicates: [],
        secret_conflicts: [],
        project_list: [],
        trusted_device_list: [
          {
            device_id: "phone-demo",
            fingerprint_hex: "a1".repeat(32),
            name: "Phone",
            paired_ms: timestamp - 86_400_000,
            last_sync_ms: timestamp - 60_000,
          },
        ],
        discovery_browse: [],
        conflict_list_all: [],
        conflict_count: 0,
        sync_listen_start: 43123,
        settings_get: { auto_lock_minutes: 5, clipboard_clear_seconds: 30, auto_sync: true },
        device_identity: { device_id: "windows-demo", fingerprint: "b2".repeat(32) },
        pairing_host_start: {
          address: "192.168.1.20",
          port: 54118,
          code: "418207",
          device_id: "windows-demo",
          fingerprint_display: "B2:",
        },
        "plugin:window|is_maximized": false,
      };

      const invoke = async (command: string, args?: { event?: string; handler?: number }) => {
        if (command === "plugin:event|listen" && args?.event && args.handler) {
          listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
          return args.handler;
        }
        return answers[command] ?? null;
      };

      Object.assign(window, {
        __TAURI_INTERNALS__: {
          invoke,
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          plugins: { event: { unregisterListener() {} } },
          transformCallback(callback: (...args: unknown[]) => unknown) {
            callbacks.set(next, callback);
            return next++;
          },
          unregisterCallback: (id: number) => callbacks.delete(id),
          runCallback: (id: number, ...args: unknown[]) => callbacks.get(id)?.(...args),
        },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        demoEmit(event: string, payload: unknown) {
          for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
        },
      });
    },
    { secrets, record, unlocked, timestamp: now },
  );
}

const showCode = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { demoEmit(event: string, payload: unknown): void }).demoEmit(
      "pairing://sas-ready",
      {
        sas: "730164",
        peer_device_id: "Your phone",
        peer_fingerprint_display: "9C:41:7E:02:D5:B8",
      },
    ),
  );

const out = (name: string) => path.resolve("test-results", "site", name);

test("capture website images", async ({ page }, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  await installRuntime(page, true);
  await page.goto("/vault");
  await expect(page.getByText("STRIPE_SECRET_KEY")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  if (!desktop) {
    await page.screenshot({ path: out("phone-vault.png") });
    const joining = await page.context().newPage();
    await installRuntime(joining, false);
    await joining.goto("/");
    await joining.getByRole("button", { name: /Join an existing/ }).click();
    await joining.getByLabel("Address").fill("192.168.1.20");
    await joining.getByLabel("Port").fill("54118");
    await joining.getByLabel("Pairing code").fill("418207");
    await joining.getByRole("button", { name: "Connect" }).click();
    // The app may still be subscribing when the first event goes out.
    await expect(async () => {
      await showCode(joining);
      await expect(joining.getByText("730164")).toBeVisible({ timeout: 250 });
    }).toPass();
    await joining.screenshot({ path: out("phone-pair.png") });
    return;
  }

  await page.screenshot({ path: out("desktop-vault.png") });
  await page.getByRole("button", { name: /^DATABASE_URL/ }).click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Reveal", exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: out("desktop-secret.png") });
  await page.goto("/vault/devices");
  await page
    .getByRole("button", { name: /Pair a device/ })
    .first()
    .click();
  await expect(page.getByText(/418\s?207/)).toBeVisible();
  await showCode(page);
  await expect(page.getByText("730164")).toBeVisible();
  await page.waitForTimeout(400);
  await page.getByRole("dialog").screenshot({ path: out("desktop-pair.png") });
});
