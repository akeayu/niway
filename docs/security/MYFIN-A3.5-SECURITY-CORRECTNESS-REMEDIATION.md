# MYFIN A3.5 / A4 — Security and Correctness Remediation Work Package

**Repository:** akeayu/myfin  
**Branch:** fix/android-local-first-device-feedback  
**Starting baseline:** f661ede4c2fc79ed0b2e4c649ef522e7c5476922  
**Release decision:** NO-GO until all P0 gates pass and independent A4 review is complete.

## Scope and execution rules

This work package is limited to the existing feature branch. Do not merge, deploy, reset databases, clear user storage, replace existing encrypted databases, or weaken financial assertions. Preserve all ledger history and existing business-vault files. Every verification run must assert and report the exact checked-out commit SHA.

## P0.1 — Key and diagnostic exposure audit

### Evidence and risk

The Android acceptance script previously emitted unrestricted adb logcat output on emulator boot/install failures, acceptance failures, and timeouts. It also copied raw Logcat into CI artifacts. Capacitor bridge and native plugin diagnostics may include plugin request/response details; unrestricted capture is therefore not an acceptable CI evidence channel.

### Initial containment implemented

- Replace unrestricted Logcat dumps with an explicit allowlist of non-secret MYFIN diagnostic tags.
- Redact long Base64-shaped values before printing or saving diagnostics.
- Ensure console output and uploaded acceptance logs use the same safe capture path.
- Retain owner acceptance markers, startup timing, KDF timing, SQLCipher verification evidence and key-vault trace tags needed for troubleshooting.
- Never log raw key bytes, encoded secrets, passwords, PINs, recovery envelopes, wrapped-key values, or complete Capacitor plugin payloads.

### Required follow-up audit

### Repository-wide audit findings — additional P0 work remains

The initial containment in this commit is limited to the owner-vault acceptance script. A read-only scan of 16 shell/workflow files found additional diagnostic paths that must be remediated before running their workflows against secrets or using their artifacts as release evidence:

- scripts/verify-android-full-app-acceptance.sh — captures the full Logcat stream to first-install and process-restart artifacts and captures the crash buffer.
- scripts/verify-android-smoke.sh — emits crash-buffer and broad all-buffer snapshots; its continuous capture includes Capacitor console output and verbose key-vault trace tags.
- scripts/verify-webview-control-only.sh — captures unfiltered Logcat and broad crash/all-buffer diagnostics.
- scripts/verify-android-finance-persistence.sh — captures the crash buffer on failure; its main-buffer capture is tag-filtered.
- scripts/build-webview-control.sh — forwards arbitrary WebView console messages to Android Logcat; verify that no sensitive app payloads are ever loaded into this standalone control.

Relevant workflows: android-app-shell.yml, android-integrated-acceptance.yml, android-sqlcipher.yml and android-finance-persistence.yml. These are not cleared by the owner-vault script fix.

The follow-up must either emit only fixed, non-secret native acceptance markers through dedicated tags or use an explicit safe allowlist. Do not include complete Capacitor/Console streams, unrestricted crash buffers or arbitrary WebView console payloads in CI artifacts. Keep the current owner-vault acceptance script's safe capture as the required pattern, and extend the regression test to cover every acceptance script once each script is remediated.

- Inspect every native Log.*, JavaScript console.*, Gradle task output, shell trace, workflow artifact and crash diagnostic.
- Review the historical failed run and determine precisely which emitted line contained test key material. Do not reproduce the value in issues, commits, reports or new artifacts.
- Treat previously exposed test key material as compromised. Confirm it was ephemeral acceptance-only material; if any persistent or production key was exposed, rotate/revoke through a separately validated recovery process.
- Add a CI secret-scanning gate over generated acceptance artifacts and captured logs.
- Verify no key-shaped value or plugin response appears in new run logs or artifacts.

### Acceptance

- [ ] No unrestricted Logcat output in scripts or workflows.
- [ ] No raw plugin responses or secret material in application/native logs.
- [ ] Secret-shaped canary values are redacted or excluded from all captured diagnostics.
- [ ] New exact-SHA emulator run produces sanitized logs and artifacts.
- [ ] Historical exposure is classified and any affected persistent key is rotated safely.

## P0.2 — USD base-currency acceptance correctness

Business provisioning generates currency-specific account codes when the registered base currency differs from the default seed currency. For USD, the expected income account code is 4000-USD, with currency USD.

- [x] Correct first-install USD account assertion from 4000 to 4000-USD.
- [x] Correct process-restart/reopen USD assertion from 4000 to 4000-USD.
- [ ] Run focused business-vault and finance tests.
- [ ] Run full typecheck and unit suite.
- [ ] Run exact-SHA emulator first-install and process-restart acceptance.
- [ ] Confirm USD business metadata, account code, currency and persisted ledger data after restart.

Do not change the finance service to generate a generic 4000 account for a USD business merely to satisfy the stale assertion.

## P0.3 — Encrypted backup and recovery

- [ ] User-facing encrypted export and restore for personal and every registered business database.
- [ ] Authenticated manifest containing database identity, schema/migration version, entity identity, algorithm/KDF metadata and integrity hashes; never include plaintext key material.
- [ ] Atomic export/import with temporary staging and rollback on failure.
- [ ] Integrity verification before replacing or opening restored data.
- [ ] Fresh-install restore using the recovery envelope and user-held recovery passphrase.
- [ ] Missing Keystore alias and device migration recovery behavior documented and tested.
- [ ] Corrupt, truncated, wrong-passphrase, wrong-database and partial-restore rejection.
- [ ] Preserve source database and all existing data on every failed restore.
- [ ] Physical-device export/import acceptance with a user-selected destination.

## P0.4 — Key lifecycle and cryptographic boundaries

- [ ] Document the actual shared app-wide SQLCipher key boundary and distinguish it from business-password access gates.
- [ ] Coordinate rotation across personal and all business database files.
- [ ] Include WAL, SHM, rollback journal and temporary database artifacts in rotation/recovery handling.
- [ ] Validate interrupted rotation recovery, rollback and reopen after process death.
- [ ] Validate Android Keystore alias loss and fail-closed behavior without silently generating replacement keys.
- [ ] Prove no key access before owner unlock and after owner lock.
- [ ] Verify every protected database with SQLCipher integrity checks after rotation.

## P0.5 — Exact-SHA acceptance and release evidence

- [ ] Foundation typecheck and complete unit suite.
- [ ] Native Android build and package contract.
- [ ] KVM-backed emulator first-install, wrong PIN, correct PIN, lock, business registration, entity isolation and USD assertions.
- [ ] Process restart, business-password rejection/acceptance, SQLCipher reopen and USD persistence.
- [ ] Verify exact APK SHA-256 against the staged APK.
- [ ] Inspect every job, skipped step, test count, JUnit result, log and artifact.
- [ ] Repeat on a supported physical Android handset.
- [ ] Independent security and financial-correctness review.
- [ ] Production-signed release artifact and explicit release approval.

## P1 — Localization and product specification

Companion specifications:
- docs/product/MYFIN-LOCALIZATION-AND-EC-CALENDAR-SPEC.md
- docs/product/MYFIN-V1.1-FINANCIAL-WORKFLOWS-SPEC.md

These are specification work packages, not claims that those features have been implemented.

## Current gate

**NO-GO.** The previous emulator acceptance failed and its diagnostics require the new safe-capture implementation to be verified. A prior device APK build passed, but it does not establish the new candidate's acceptance. No merge or deployment is authorized by this work package.