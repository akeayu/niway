# Android acceptance and release gates

## Exact-SHA workflow

Local-first v1.0 workflow: `.github/workflows/myfin-v1-local-first.yml`.

The separate `.github/workflows/android-app-shell.yml` remains the explicit remote-auth compatibility acceptance workflow.

The workflow checks out the requested source SHA (not a PR merge ref), asserts `git rev-parse HEAD`, typechecks and runs the unit suite, builds the CI acceptance APK, verifies the package contract, checks KVM, runs first-install and process-restart acceptance against the exact staged APK, then builds separate normal-auth and empty-data preview APKs.

## Package separation

- `com.myfin.app` — v1.0 local-first owner enrollment/unlock, encrypted database `myfin_finance_v2`; remote API is not required on this path.
- Remote-auth compatibility builds must explicitly set `VITE_MYFIN_LOCAL_FIRST=0` and pass `-PmyfinLocalFirst=false` to Gradle.
- `com.myfin.app.preview` — preview-only auth bypass, database `myfin_finance_preview`, no synthetic transactions. This is the recommended package for physical UI review.
- `com.myfin.app.acceptance` — CI-only bypass and synthetic fixtures, database `myfin_finance_acceptance`. Never use for real records.

The legacy `myfin_finance` database is left untouched and is not loaded by the current normal app. It must not be deleted or migrated until any prior local data is reviewed.

## Emulator acceptance evidence

The CI acceptance test must prove:
1. KVM is available; no TCG fallback.
2. The exact APK is installed, and its SHA-256 matches the staged artifact.
3. First-install marker is observed.
4. Process-restart marker is observed after force-stop/reopen.
5. Encrypted database reopening is confirmed.
6. Failure marker is absent; crash logcat and ADB device diagnostics are uploaded.
7. Normal-auth and empty-data preview APKs are separately built and packaged.

The acceptance APK's three synthetic transactions are expected test fixtures, not production seed data. The preview APK has no transactions and only creates the default zero-balance chart of accounts.

## Production release gates

The local-first v1.0 core does not require a remote API, email delivery, or subscription checkout. Those remain optional online/compatibility capabilities and are not blockers for local ledger operation.

- Complete independent SQLCipher/Android Keystore review, including key-loss, rotation and recovery behavior.
- Complete physical-device validation on a supported handset.
- Verify encrypted backup export/import and fresh-install recovery through the user-facing file workflow.
- Complete physical-device validation on a supported handset.
- Produce and verify a production-signed release artifact.
- Obtain explicit release/merge approval.

**Current status: exact-SHA local-owner emulator acceptance passed on `83686496e677f956382e851b47f24b59942fe370` (run `49440315896`). This is not production release approval. Physical-device validation, independent security review, signed release artifact and explicit release approval remain open. No merge or deployment has been performed.**
