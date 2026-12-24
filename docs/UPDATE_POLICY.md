# Envryn - Update Policy

## Decision: no auto-updater

Envryn never contacts a server to look for updates - no released code makes HTTP requests
(`deny.toml` bans them), no `tauri-plugin-updater`, no background version check, and no code path that could silently fetch and run a different binary
than the one the user installed.

This is a deliberate evaluation, not an oversight, and specifically because of *what* Envryn is:

1. **An auto-updater is a second, standing network-attack surface for a secrets manager.**
   Whatever endpoint it polls becomes something an attacker who compromises DNS, a CDN, or the
   update server itself can use to serve a malicious binary to every installed copy of the app at
   once - the single highest-leverage attack against any auto-updating desktop application.
2. **An unsigned auto-updater is arguably worse than no updater.** Tauri's updater plugin signs
   update artifacts with its own minisign-based scheme *in addition to* - not instead of - real
   Authenticode code signing on the binaries themselves. Envryn has neither yet (see
   `releasing/RELEASE_SIGNING.md`). Shipping an auto-updater before the underlying binaries are even signed
   would train users to trust silent, unverified binary replacement - precisely the pattern a
   password manager should not normalize.

**Revisit this** once real Authenticode signing exists (`releasing/RELEASE_SIGNING.md`).

## How users find out about a new version

**Settings > Check for updates** opens the download page in the user's own browser. The page
compares the installed version with the latest release and says whether there is anything to
install. The app makes no request itself. The address is fixed in the Rust code, and the installed
version travels in the part of the address after `#`, which browsers do not send to the server.

Watching releases on GitHub is the alternative for anyone who wants to be notified.

## The manual update process, until then

Documented here so it's secure by construction, not left to a user's own judgment call about
what "the real download" looks like.

1. **Only get a new installer from the GitHub Releases page for this exact repository**
   (`github.com/Gr33nOps/Envryn/releases`) - never from a link in an email, a search result, or
   any third-party mirror. This project has one authoritative distribution point.
2. **Verify the SHA-256 checksum before running anything.** Every release's notes publish the
   checksum for each artifact (MSI and NSIS `.exe`) - this project's own convention, matching how
   `audits/SECURITY_REMEDIATION_REPORT.md` and this pass's own build verification already record them.
   On Windows:
   ```powershell
   Get-FileHash .\Envryn_x.y.z_x64-setup.exe -Algorithm SHA256
   ```
   Compare the output against the release notes' published value before running the installer -
   not after. A mismatch means the download is corrupted or, worse, not the real artifact; do not
   run it either way.
3. **Run the new installer directly over the existing install** - this is a real in-place
   upgrade, not a reinstall-from-scratch:
   - The WiX (MSI) upgrade code is deterministically generated from the product name (see
     `releasing/RELEASE_SIGNING.md` §4's review of `WixConfig`) and stays stable release to release unless
     someone deliberately overrides it, which lets Windows Installer recognize a new MSI as an
     upgrade of the same product rather than a separate, conflicting install.
   - Neither installer touches the vault database, which lives under the OS app-data directory
     (`app_data_dir()`), entirely separate from the install directory both installers write to
     (`Program Files` for MSI, a per-user directory for NSIS - see `releasing/RELEASE_SIGNING.md`'s sibling
     review and `releasing/CLEAN_VM_TEST_CHECKLIST.md` §1/§8 for where exactly). An in-place upgrade does
     not touch, migrate, or risk the vault.
4. **Once signing exists** (`releasing/RELEASE_SIGNING.md`), this same manual process gains a second,
   independent integrity check for free: Windows itself will show the binary as signed by a
   verified publisher, on top of the checksum comparison above - belt and suspenders, not a
   replacement for either.
