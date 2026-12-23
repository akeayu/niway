# MYFIN exact-SHA Android emulator acceptance result

Status: PASS — the latest candidate workflow completed clean-install and encrypted process-restart acceptance.

## Source and workflow identity

- Repository: `akeayu/myfin`
- Branch: `fix/a3-emulator-exact-sha-acceptance`
- Exact checked-out source SHA: `5fb0b0caf0e964b444f062ffa58a37b3da83a541`
- Workflow run: [49111792904](https://github.com/akeayu/myfin/actions/runs/49111792904)
- Job ID: `151073023678`
- Run conclusion: `success`
- Checkout assertion: passed; checked-out HEAD matched the exact source SHA.
- KVM preflight: passed; emulator ran with hardware acceleration.

## Build and test results

- Node.js 22 and Java 21 setup: PASS.
- Dependency installation: PASS.
- Typecheck and unit suite: PASS.
- Full MYFIN app build with CI-only acceptance entrypoint: PASS.
- Native Android project generation and plugin registration: PASS.
- Single candidate APK assembly: PASS.
- APK content/contract and no-demo-placeholder verification: PASS.
- Clean first install and acceptance marker: PASS.
- Force-stop and process restart with encrypted database reopen: PASS.
- Failure marker: not present.
- Crash buffer capture: empty (no crash entries recorded).

## Binary identity

- APK path in artifact: `myfin-candidate.apk`
- APK SHA-256: `e8130341e012ae0ad13998f05e8c317574569ec66a33d044e621ae2930c1d775`
- Artifact name: `myfin-android-exact-sha-acceptance`
- Artifact ID: `16675062527`
- Artifact ZIP SHA-256: `9afac47908108c47562845f0675b2f18c2fe64bfbe3f8c9f5f9cd365b27a7084`
- Artifact retention expiry: 2026-12-27.
- The acceptance script staged the APK and compared it byte-for-byte with the APK installed by ADB. The same binary produced both acceptance markers.

## Emulator evidence

- Android release: 14.
- Android API: 34.
- Emulator build fingerprint: `Android/sdk_phone64_x86_64/emu64x:14/UE1A.230829.036.A1/11228894:userdebug/test-keys`.
- `MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS`: observed; 3 synthetic transactions and personal/business workspace account counts recorded.
- `MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS`: observed; 3 transactions verified, encrypted database reopened.
- Full logs: `first-install.log` and `process-restart.log` in the workflow artifact.

## Scope and remaining gates

This APK is built with `VITE_MYFIN_ACCEPTANCE=1`; it enters a synthetic local workspace and bypasses the normal authentication gate. It verifies local encrypted finance persistence and process restart, not real API authentication. It is a debug acceptance candidate, not a production distribution APK.

Physical handset validation remains NOT RUN and must be completed using the exact APK above. Device-specific Keystore security level, SQLCipher sidecar inspection, key rotation/recovery, independent security review, production signing, backend/mail/billing readiness and production release approval remain separate gates.

No merge or deployment is authorized by this test result.
