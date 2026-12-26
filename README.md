<a href="https://gr33nops.github.io/Envryn/"><img src="site/public/img/share.png" alt="Envryn: get your secrets out of .env files. A sample file, readable on the left and encrypted on the right."></a>

# Envryn

Envryn is an encrypted vault for API keys, database logins, SSH keys and other developer secrets. It runs on your Windows PC and Android phone. There is no account and no cloud: the two devices sync directly over your own Wi-Fi.

[![CI](https://github.com/Gr33nOps/Envryn/actions/workflows/ci.yml/badge.svg)](https://github.com/Gr33nOps/Envryn/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Gr33nOps/Envryn?label=release&color=00b24c)](https://github.com/Gr33nOps/Envryn/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-555)](LICENSE)

**[Download for Windows or Android](https://gr33nops.github.io/Envryn/#download)**

<p>
  <img src="docs/assets/screenshots/desktop-vault.png" width="60%" alt="Envryn on Windows, listing secrets by project and environment">
  <img src="docs/assets/screenshots/mobile-vault.png" width="18.4%" alt="The same vault in the Envryn Android app">
  <img src="docs/assets/screenshots/mobile-sync.png" width="18.4%" alt="The Sync page on Android with one paired device online">
</p>

The secrets in these screenshots are made up.

## What it does

- Imports a `.env` file: drop it on the window and every line becomes a secret.
- Recognises more than 70 key formats. Paste `sk_live_...` and it suggests a Stripe API key named `STRIPE_SECRET_KEY`. If it does not know a format, it says so.
- Sorts secrets by project and by development, staging or production.
- Syncs paired devices over your local network whenever both are open and unlocked. You confirm a six-digit code to pair them.
- Warns you before a key expires, if you give it a date.
- Clears copied secrets from the clipboard, and locks itself when idle or when you leave the Android app.
- Makes encrypted backups with their own password, saved wherever you choose.
- Unlocks with Windows Hello, if you turn it on.

## Security

Each record is encrypted with XChaCha20-Poly1305, and your master password is stretched with Argon2id. Paired devices talk over mutually authenticated TLS. The app makes no web requests and has no analytics. The interface is treated as untrusted, so every sensitive operation is checked in the Rust core.

Know these limits before you rely on it:

- Envryn has not had an independent security audit.
- It cannot protect you from malware running while the vault is unlocked.
- Nobody can reset a forgotten master password.
- Removing a paired device stops sync, but that device keeps the copy it already has.
- The Windows installers are not code-signed yet.

The [threat model](docs/THREAT_MODEL.md) and [cryptography notes](docs/CRYPTOGRAPHY.md) have the details. Please report vulnerabilities privately, as described in the [security policy](.github/SECURITY.md).

## Install

Get the files from the [website](https://gr33nops.github.io/Envryn/#download) or from [Releases](https://github.com/Gr33nOps/Envryn/releases/latest).

| System | File |
| --- | --- |
| Windows 10 or 11 | `Envryn_<version>_x64-setup.exe` |
| Windows, managed PCs | `Envryn_<version>_x64_en-US.msi` |
| Android 10 or newer | `Envryn_<version>_android-universal.apk` |

Windows may warn about an unknown publisher, and Android will ask you to allow the install. To check a Windows download first, run this and compare the result with `SHA256SUMS.txt` in the release:

```powershell
Get-FileHash .\Envryn_<version>_x64-setup.exe -Algorithm SHA256
```

**Updating:** Envryn does not update itself. Settings > Check for updates opens the website and tells you if there is a newer version. Install it over the old one and your vault stays in place.

**Uninstalling:** on Android this deletes the vault, so make a backup first. On Windows the vault stays in `%APPDATA%\dev.envryn.vault` until you delete that folder yourself.

## Build from source

You need Node.js 20 or newer, stable Rust 1.89 or newer, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/). Android builds also need Android Studio and the Android SDK.

```powershell
git clone https://github.com/Gr33nOps/Envryn.git
cd Envryn
npm ci
npm run tauri:dev
```

| Folder | Contents |
| --- | --- |
| `crates/envryn-core` | Vault, encryption, storage and sync, in Rust |
| `src-tauri` | The app shell and the commands the interface can call |
| `apps/ui` | The interface, in React |
| `packages/contract` | TypeScript types generated from the Rust ones |
| `site` | The website |

[CONTRIBUTING.md](CONTRIBUTING.md) lists the checks to run before a pull request, and the [documentation index](docs/README.md) links to the architecture, testing and release guides.

## Help and support

Found a bug? [Open an issue](https://github.com/Gr33nOps/Envryn/issues/new/choose). Have a question? Ask in [Discussions](https://github.com/Gr33nOps/Envryn/discussions).

Envryn is free under the [MIT License](LICENSE). If it helps you, you can [support it on Ko-fi](https://ko-fi.com/zain021xd).
