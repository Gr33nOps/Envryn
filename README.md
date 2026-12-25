<div align="center">

<img src="docs/assets/logo.png" alt="Envryn logo" width="88" height="88">

# Envryn

**A private, local-first secrets vault for developers.**

Keep API keys, tokens, database credentials, SSH keys, and secure notes encrypted on your own devices. No account. No cloud vault. No telemetry.

[![CI](https://github.com/Gr33nOps/Envryn/actions/workflows/ci.yml/badge.svg)](https://github.com/Gr33nOps/Envryn/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Gr33nOps/Envryn/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/Gr33nOps/Envryn/actions/workflows/github-code-scanning/codeql)
[![Latest release](https://img.shields.io/github/v/release/Gr33nOps/Envryn?label=release&color=16b364)](https://github.com/Gr33nOps/Envryn/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-informational)](LICENSE)
[![Windows](https://img.shields.io/badge/Windows-supported-0a84ff)](#install)
[![Android](https://img.shields.io/badge/Android-supported-3ddc84)](#install)

[Website](https://gr33nops.github.io/Envryn/) · [Download](https://gr33nops.github.io/Envryn/#download) · [Security](.github/SECURITY.md) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Support the project](https://ko-fi.com/zain021xd)

</div>

<a href="https://gr33nops.github.io/Envryn/"><img src="site/public/img/share.png" alt="Get your secrets out of .env files. A sample file, readable on the left and encrypted on the right."></a>

## See Envryn in action

<table>
  <tr>
    <td width="58%"><img src="docs/assets/screenshots/desktop-vault.png" alt="Envryn desktop vault with secrets organized by project and environment"></td>
    <td width="21%"><img src="docs/assets/screenshots/mobile-vault.png" alt="Envryn mobile vault with touch-friendly navigation"></td>
    <td width="21%"><img src="docs/assets/screenshots/mobile-sync.png" alt="Envryn mobile sync screen with a trusted device online"></td>
  </tr>
  <tr>
    <td align="center"><strong>Desktop vault</strong></td>
    <td align="center"><strong>Mobile vault</strong></td>
    <td align="center"><strong>Local sync</strong></td>
  </tr>
</table>

The gallery uses fabricated metadata created by the repeatable screenshot test. No real credentials appear in these images.

## Why Envryn

`.env` files are convenient, but they are easy to commit, copy, or leave behind. Cloud secrets managers solve part of that problem by asking you to trust another service with your credentials. Envryn takes a different path:

- **Your vault stays local.** The encrypted vault file lives on your device.
- **Sync is direct.** Approved devices sync over your local network without a relay server.
- **There is no account.** Envryn does not need an email address, subscription, or hosted control plane.
- **Security decisions live in Rust.** The interface never gets to bypass vault policy.
- **Nothing phones home.** Envryn makes no HTTP requests at all. Its only network traffic is sync with devices you paired yourself.
- **The limits are documented.** Envryn has not received an independent third-party audit, and its [threat model](docs/THREAT_MODEL.md) says what it does not protect against.

## What it can do

- Store API keys, tokens, environment variables, database credentials, SSH keys, OAuth secrets, webhooks, and notes
- Organize secrets by project and Development, Staging, or Production environment
- Suggest a secret's type and name from built-in rules for 70+ key formats (`sk_live_...` becomes a Stripe API key named `STRIPE_SECRET_KEY`), and say "Unknown" instead of guessing
- Drag a `.env` file onto the app, or import it straight into a project
- Set expiration dates and see which secrets are expiring or expired
- Check for a new version from Settings, through your own browser
- Delete a project together with its secrets
- Pair Windows and Android devices with a human-verified code
- Sync encrypted records directly over the local network, automatically while both apps are open
- Create encrypted, password-protected backups, saved wherever you pick in the system file dialog
- Lock on idle or when the Android app moves to the background
- Clear copied secrets after a configurable delay
- Unlock with Windows Hello when platform protection is enabled

## Security at a glance

Envryn uses:

- XChaCha20-Poly1305 authenticated encryption for vault records
- Argon2id for master-password key derivation
- HKDF-SHA256 for domain-separated subkeys
- Mutually authenticated TLS for paired-device sync
- Windows DPAPI for optional platform protection
- Android screenshot blocking, backup blocking, and sensitive clipboard labels

Security claims are backed by unit tests, integration tests, browser journeys, accessibility checks, fuzz targets, CodeQL, Semgrep, Gitleaks, OSV-Scanner, `cargo-audit`, `cargo-deny`, and npm audit.

Start with the [threat model](docs/THREAT_MODEL.md), [cryptography notes](docs/CRYPTOGRAPHY.md), and [security testing guide](docs/SECURITY_TESTING.md). To report a vulnerability, read the [security policy](.github/SECURITY.md) and use GitHub private vulnerability reporting.

## Install

Download the newest version from the [Envryn website](https://gr33nops.github.io/Envryn/#download) or [GitHub Releases](https://github.com/Gr33nOps/Envryn/releases).

### Windows

Choose either installer:

- `Envryn_<version>_x64-setup.exe` for the usual setup experience
- `Envryn_<version>_x64_en-US.msi` for Windows Installer deployments

Both install the same application. Windows packages are not code-signed yet, so SmartScreen may show an unknown publisher warning. Verify the file against `SHA256SUMS.txt` before running it.

### Android

Install `Envryn_<version>_android-universal.apk` on Android 10 or newer. Android will ask you to allow installation from an unknown source because Envryn is distributed directly through GitHub.

The Android APK is signed with the same Envryn release identity across updates.

### Verify a download

On PowerShell:

```powershell
Get-FileHash .\Envryn_<version>_x64-setup.exe -Algorithm SHA256
```

Compare the result with the matching entry in the release's `SHA256SUMS.txt`. Release downloads also include a CycloneDX software bill of materials.

## Update or uninstall

Envryn does not update itself. **Settings > Check for updates** opens the website, which tells you whether a newer version exists. Install it over the existing version and your vault remains in place.

Uninstalling on Windows does not delete your vault. On Android it does, so make a backup first.

To remove the Windows vault data too:

1. Uninstall Envryn.
2. Press `Win+R`, enter `%APPDATA%`, and remove `dev.envryn.vault`.
3. Optionally remove `%LOCALAPPDATA%\dev.envryn.vault`, which contains WebView cache data rather than vault secrets.

Read [the update policy](docs/UPDATE_POLICY.md) for the reasoning and recovery guidance.

## Build from source

### Prerequisites

- Node.js 20 or newer
- Rust 1.89 or newer (stable)
- Windows with the [Tauri prerequisites](https://tauri.app/start/prerequisites/)
- Android Studio and the Android SDK for Android builds

```powershell
git clone https://github.com/Gr33nOps/Envryn.git
cd Envryn
npm ci
npm run tauri:dev
```

Useful checks:

```powershell
cargo test --workspace
cargo clippy --workspace --all-targets --all-features -- -D warnings
npm run lint
npm run typecheck
npm run test:coverage --workspace @envryn/ui
npm run test:e2e
npm run test:bundle-budget
npm run test:security-invariants
npm run screenshots:readme
```

The repository includes pre-commit and pre-push hooks under `.githooks/`. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and pull request expectations.

## Architecture

```text
apps/ui/             React and TanStack Router interface
crates/envryn-core/  Vault, cryptography, storage, sync, classification, and platform policy
src-tauri/            Tauri commands and native application shell
packages/contract/   TypeScript bindings generated from Rust IPC types
```

The UI is treated as untrusted. Sensitive operations cross a typed Tauri boundary and are enforced by the Rust core.

Read [the architecture guide](docs/ARCHITECTURE.md) for data flows and design decisions.

## Documentation

- [Documentation index](docs/README.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Cryptography](docs/CRYPTOGRAPHY.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Security invariants](docs/SECURITY_INVARIANTS.md)
- [Security and privacy testing](docs/SECURITY_TESTING.md)
- [Quality testing](docs/QUALITY_TESTING.md)
- [Dependency policy](docs/DEPENDENCY_POLICY.md)
- [Release process](docs/RELEASE_PROCESS.md)

## Project status

Envryn 1.0 is the first stable release, for Windows and Android. Know these limits before you rely on it:

- Windows installers do not have a trusted publisher signature yet.
- Android has less physical-device coverage than Windows, and unlocks with the master password only.
- There is no automatic updater.
- Removing a paired device stops sync but cannot erase the copy that device already has.
- The project has completed an internal security review, not an independent audit.

If you find a bug, [open an issue](https://github.com/Gr33nOps/Envryn/issues/new/choose). For questions, use [Discussions](https://github.com/Gr33nOps/Envryn/discussions). If you want to help, read [CONTRIBUTING.md](CONTRIBUTING.md).

## Support the project

Envryn is free and open-source software, and it will stay that way. If it is useful to you and you would like to support its continued development, you can [buy me a coffee on Ko-fi](https://ko-fi.com/zain021xd). Donations are entirely optional, but every contribution helps fund testing, security improvements, and future releases.

## License

Envryn is available under the [MIT License](LICENSE).
