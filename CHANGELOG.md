# Changelog

Notable user-facing changes are recorded here. Envryn follows semantic versioning.

## 1.1.0 - 2026-12-26

Both apps are redesigned, in black with Envryn's green, and the typeface and mark of the website.

- Android: tabs along the bottom, type filters, full-screen search, and the main button of each page within reach of the thumb. An open secret or device is its own screen.
- Windows: a denser list, search and Lock in the sidebar, and details beside the list that stay usable in the smallest window.
- Trusted devices is now called Devices. Renaming and deleting a project are in its options menu.
- The add and edit forms start with the name and value, and every field has a visible label.
- Sync shows how many edits need a decision, and does not claim to be up to date while some are waiting.
- Higher text contrast and larger touch targets.
- Dates older than a month are shown in months or years.
- No white flash on start, and Android's status bar icons stay readable in light mode.
- A newly paired device asks for a name, and shows a short label until it has one, instead of a long ID.
- Android: the app icon is no longer cropped at the edges, and it follows the phone's themed icons.
- Android: the keyboard no longer covers the lower fields and the Save button, and the system navigation bar no longer covers the app's own, on phones with an older WebView.

## 1.0.0 - 2026-12-25

The first stable release.

- Settings has a Check for updates button. It opens the Envryn website in your browser, which tells you whether you have the newest version. The app itself still makes no web requests.
- Removing a paired device now explains that the device keeps its copy of the vault, and what to do if it was lost or stolen.
- Android's Back button now closes an open secret, dialog or menu, then returns to the previous page. It used to jump to the unlock screen while the vault was still open.
- Changing the master password now says that it applies to this device only.
- Fixed a low-contrast button and two controls that screen readers announced differently from their visible text.
- Updated the app framework, interface and networking libraries. Several unmaintained libraries are no longer included.

## 0.2.1-beta - 2026-12-24

### Safer

- Copying or viewing a secret now includes every field, such as a database password or an SSH passphrase, along with its notes.
- Changing a secret's type warns you before any field would be lost.
- Pairing always needs the full 6-digit code. The QR code on the Devices page did not work and was removed.
- If some records cannot be read, the vault says so instead of hiding them.
- Locking reports a failure instead of looking locked when it is not.
- Updated the bundled SQLite, TLS, Jackson (Android) and other libraries to releases with known security fixes.

### Easier to use

- Projects can be renamed without losing their secrets.
- Each secret has a More actions menu, and secrets can be deleted from the list.
- The Sync link shows how many conflicts are waiting for you.
- The Add secret form asks before discarding what you typed.
- Importing a .env file lists the lines it could not read.
- Search, forms and menus work properly with a keyboard and a screen reader, and very small text is larger.
- Large vaults scroll and filter faster.

## 0.2.0-beta - 2026-09-24

### Local AI removed: a faster, lighter app

- The optional local AI is gone: no model to download (it was about 1 GB), no background worker process, and no AI settings. The app starts faster, uses less memory, and the installer is smaller. On first launch, a model downloaded by an earlier version is deleted to free the space.
- Envryn now has no HTTP client at all. The only network traffic it can make is sync with your own paired devices on your local network.

### Suggest name and Suggest type, rule-based

- Both buttons now use built-in rules for more than 70 known key formats (Stripe, OpenAI, GitHub, AWS, Slack, database URLs, private keys, JWTs, and more) plus common variable-name conventions. Results are instant and work offline.
- When a value is not recognised, Envryn says "Unknown" and leaves your field alone instead of guessing. Pasting a full `NAME=value` line suggests `NAME`.
- Search still understands phrases such as "production database", using the same rules.

### Projects can be deleted

- A project page now has a Delete button. It confirms how many secrets go with the project, then removes both. The deletion syncs to paired devices.

### Backups that save where you choose

- Backup and restore now use the system Save and Open dialogs, on Windows and Android, so any folder you can pick (Downloads, a USB drive, a cloud folder) works. This fixes the "can't back up, change the location" error.
- Restoring while the vault is unlocked now works; the previous vault file is kept aside with a timestamp.

### Sync works both ways, automatically

- Fixed phone-to-PC sync on PCs with WSL, Hyper-V, or VPN network adapters. The phone was trying those virtual addresses first and timing out; it now tries the address on your own network first and gives up on dead addresses in seconds.
- New "Sync automatically" setting (on by default): while both apps are open and unlocked, paired devices sync every 30 seconds, so changes show up without pressing Sync.
- The sync notification now reports what was sent and what was received, instead of "0 secrets synced" after a sync that sent changes.

### Mobile fixes

- The rename and delete project controls and the secret row actions are now always visible on touch screens, where there is no hover to reveal them.
- Tidied the project header spacing and empty state on small screens.

## 0.1.10-beta - 2026-09-22

### Sync now updates what you see

- Fixed device sync reporting success while the receiving device kept showing its old secrets. Reconciled records were being written to the database but the running app kept serving the list it had loaded at unlock, so a synced phone or PC looked unchanged until it was relocked or restarted. Both the device that pushes and the device that receives now refresh their in-memory view the moment a sync applies anything, and the open screen refetches automatically.
- The Sync page now keeps its "Online / Offline" indicator live by re-checking the local network on a short interval, so a paired device that is open and reachable shows as connected without pressing Sync first.

### Easier .env import

- You can now drag a `.env` file straight onto the import dialog, or pick one with a file button, instead of only pasting its contents. Nothing leaves the device -- the file is read locally.
- Added an "Import .env" action inside a project (on the project header and its empty state), so credentials can be brought into the project you are already looking at, with the project and environment prefilled.

### Expiration dates

- Secrets can now have an optional expiration date, set when creating or editing, and applied to a whole `.env` import at once. It suits credentials that lapse -- an IGDB app token (about 60 days), a password with a rotation deadline.
- Expiring and expired secrets are flagged in the list and in the detail panel; a secret is never deleted automatically.

### Local AI starts with the app

- When local AI is enabled in Settings, its on-device worker now starts automatically when the app opens, instead of needing the toggle pressed again each session. It stays best-effort and silent: never blocks the window, and remains off unless you have turned it on.

## 0.1.9-beta - 2026-08-29

### Better release confidence

- Added Playwright journeys for desktop and Pixel-sized mobile layouts, including onboarding, navigation, sync, settings, and serious accessibility violations.
- Added frontend coverage thresholds and bundle-size budgets to prevent quiet quality regressions.
- Expanded the tested frontend behavior to 83 unit and component tests alongside the Rust workspace suite.
- Fixed the recurring SonarQube Cloud failure by running the Playwright binary installed by `npm ci` and preventing unpinned `npx` commands in workflows.

### Safer dependency scanning

- Updated the Android release runtime to Jackson 2.18.9.
- Changed OSV scanning to inspect the dependencies that actually ship in the Android release instead of reporting build-only Android tooling as application dependencies.
- Kept Cargo, npm, Android runtime, Semgrep, CodeQL, SonarQube Cloud, secret scanning, and invariant checks in the release gate.

### Project polish

- Added current desktop and mobile screenshots generated from a repeatable test with fabricated data.
- Reworked the README and documentation index for users and contributors.
- Added contribution, support, conduct, issue, pull request, ownership, and release-note templates.
- Removed em dashes from project documentation.

## 0.1.8-beta - 2026-08-28

- Restored Android-to-PC sync discovery by holding Android's Wi-Fi multicast lock and keeping the sync listener alive for the full unlocked session.
- Reworked the vault for mobile with bottom navigation, touch-sized controls, responsive cards and sheets, safe-area spacing, and phone-first alignment while preserving Envryn's desktop branding.
- Added Android screenshot blocking, sensitive clipboard labels with safe timed clearing, disabled Android backups, and immediate background/screen-off locking.
- Raised Android support to Android 10 (API 29) or newer so a secrets manager cannot be installed on platform versions that no longer receive security fixes.
- Added reproducible free security gates using Gitleaks, OSV-Scanner, Semgrep, cargo-audit, cargo-deny, npm audit, invariant checks, protocol/identity fuzzing, and local MobSF APK analysis.
- Added a native Android clipboard plugin and hardened Android packaging so generated projects receive the required security and multicast configuration automatically.

## 0.1.6-beta

- Fixed Android pairing and restored branded Android launcher assets.
