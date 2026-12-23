# MYFIN v1.0 — A3.2 Android Local Owner Security Design

Status: Android local-owner startup integration implemented on `feat/v1-android-local-first-startup`. Exact-SHA CI run `49440315896` passed at `83686496e677f956382e851b47f24b59942fe370`; physical-device validation and independent security review remain open.

## Objective
Replace the mandatory remote-account gate with a local owner enrollment and unlock flow while preserving the existing Android SQLCipher and Android Keystore guarantees. The owner credential is a local authorization factor. It is never a server password, is never synchronized, and is never stored in plaintext.

## Security boundary
The native Android boundary is authoritative. A JavaScript-only gate is insufficient because renderer code can be modified or invoked independently of the visible login form.

The local owner state machine and database-key lifecycle must be coupled:
- First installation: no owner record exists; only enrollment and recovery setup are available.
- Enrolled + locked: only unlock, recovery, and non-sensitive help are available.
- Enrolled + unlocked: the application may request its database key and open the encrypted finance database.
- Background, explicit lock, inactivity timeout, and process restart: transition to locked.
- Invalid credential: remain locked; never clear owner metadata or generate a replacement database key.
- Missing Keystore alias, invalid wrapped key, SQLCipher verification failure, or inconsistent owner metadata: fail closed and preserve all existing database artifacts.

The native key-vault plugin must refuse getOrCreateDatabaseKey while a local owner session is locked. Unlock state must be held in process memory, not a durable boolean preference. Process death therefore locks the application automatically.

## Credential handling
- Derive a credential verifier using PBKDF2-HMAC-SHA256 with a fresh 16-byte random salt and the existing 600,000-iteration policy.
- Use a constant-time comparison for verifier checks.
- Persist only the salt, derived verifier, owner identifier, display name, locale, and creation timestamp in app-private storage.
- Never persist the raw unlock credential or derived verifier input.
- Validate input lengths and locale values natively as well as in TypeScript.
- Add bounded failed-attempt throttling and generic unlock errors that do not reveal whether an owner record is partially present.
- Do not use the unlock credential directly as the SQLCipher key. The existing Android Keystore-wrapped random database key remains the SQLCipher key.
- Recovery must be an explicit, user-mediated flow using the existing encrypted recovery envelope. It must not silently reset the owner, replace a lost Keystore key, or overwrite an existing database.

The credential is a local app access gate; Android device lock and Keystore hardware protections remain important. Do not describe it as protection against a fully compromised/rooted device.

## Native integration contract
Add a dedicated Capacitor plugin for local owner operations: hasOwner(), enroll(displayName, locale, credential), unlock(credential), lock(reason), currentSession().
The plugin returns only the owner profile and session state. It never returns database-key bytes or credential verifier material.
The plugin must expose a process-memory isUnlocked() check callable by MyfinKeyVaultPlugin. The key-vault's getOrCreateDatabaseKey operation must require this state for normal local-first builds.
The native plugin source must be copied and registered by scripts/patch-android-manifest.mjs, with idempotent registration and generated MainActivity validation. Do not duplicate plugin registration or make the patcher non-idempotent.

## Compatibility and migration
Existing Android smoke and remote-auth acceptance paths currently open the SQLCipher database without a local owner. Do not silently break or weaken these established test paths.
The build-time runtime mode is now explicit and fail-closed:
- local-first is the default when `VITE_MYFIN_LOCAL_FIRST` is unset or set to `1`; owner enrollment/unlock is mandatory and native key access is gated.
- remote-auth compatibility is selected only by explicitly setting `VITE_MYFIN_LOCAL_FIRST=0`; matching native builds must pass `-PmyfinLocalFirst=false`. This preserves the existing API-backed login/register/recovery path without making it a v1.0 dependency.
- owner-vault acceptance is an isolated CI harness; it must never be used with production financial records.
The native Gradle patcher defaults `MYFIN_LOCAL_FIRST` to true and requires an explicit false property to disable the native owner gate.
The release build must assert local-first and reject acceptance flags, remote API requirements, and missing owner-vault registration. Do not rely on an environment variable that can be changed by a renderer at runtime to bypass native authorization.
Existing databases must be opened in place after successful owner enrollment/unlock. No destructive reset, rename, plaintext fallback, or automatic re-key is permitted. The migration from remote identity to local owner must preserve the existing finance database and offer a deliberate owner-enrollment handoff.

## App startup integration
1. Resolve trusted native platform and build mode.
2. Initialize the native owner-vault bridge.
3. If no owner exists, show local owner enrollment and recovery setup.
4. If locked, show local unlock; do not instantiate FinanceService or request the database key.
5. On unlock, obtain a short-lived in-memory session.
6. Open the existing encrypted database through CapacitorSqliteDatabase and AndroidKeystoreSecretProvider.
7. Apply immutable migrations, initialize FinanceService and BudgetService, and render the workspace.
8. On app background, explicit lock, timeout, or process restart, close database connections where feasible, clear in-memory finance state, and lock the native owner vault.
The HTTP API client, email verification, registration, and remote recovery must not be imported or initialized on the local-first path. They may remain isolated in a compatibility module, but local v1.0 startup must not require VITE_MYFIN_API_BASE_URL.

## Required acceptance evidence
Unit tests:
- first install reports no owner;
- successful enrollment persists only derived verifier material;
- duplicate enrollment is rejected without overwriting owner metadata;
- correct credential unlocks;
- wrong credential does not unlock and increments throttling;
- corrupted or partial owner metadata fails closed;
- explicit lock clears process session;
- process restart begins locked;
- local owner state is required before native database-key retrieval;
- invalid locale, empty display name, and weak credential are rejected;
- no plaintext credential appears in persisted preferences or logs.

Android native/emulator tests:
- fresh install -> enrollment -> encrypted DB creation;
- force-stop/relaunch -> unlock required;
- wrong credential -> no database key access;
- successful unlock -> existing SQLCipher database opens and integrity checks pass;
- lock/background -> subsequent database-key access refused;
- Keystore alias loss and missing wrapped key retain existing fail-closed behavior;
- encrypted backup restore remains user-mediated and does not overwrite a live database.

Release workflow:
- build exact target SHA;
- assert checked-out SHA;
- run TypeScript tests and Android native unit tests;
- assemble release APK;
- inspect APK package ID, manifest, permissions, bundled runtime mode, and absence of acceptance flags;
- install on a clean emulator, complete owner enrollment, record a transaction, force-stop, relaunch, unlock, and verify persistence;
- publish APK plus SHA-256 and test evidence as artifacts.

## Implemented startup state machine
- `startAuthentication()` now selects local-first by default. It queries the native owner record/session and shows enrollment on first install or unlock when an owner already exists.
- The local-first branch returns before the remote-auth branch. It does not initialize the HTTP API client or require `VITE_MYFIN_API_BASE_URL`; the HTTP client remains dynamically imported only by explicit remote-auth compatibility builds.
- `openLocalWorkspace()` does not reveal the finance workspace until the encrypted database, migrations, FinanceService and BudgetService finish booting successfully.
- A local-first boot failure closes the database connection, clears in-memory finance state/services, locks the native owner vault and returns to the owner gate. It does not reset or rename the existing finance database.
- The existing encrypted database name `myfin_finance_v2` remains the local-first database. The legacy `myfin_finance` database remains untouched.
- Native `MyfinKeyVaultPlugin` enforces the owner-unlocked check when `BuildConfig.MYFIN_LOCAL_FIRST` is true. The Gradle patcher now defaults that flag to true.
- Legacy remote-auth and smoke workflows explicitly select compatibility mode, so the existing online path is retained without weakening the v1.0 default.

## Remaining blockers
- Exact-SHA emulator owner-vault acceptance passed on the recorded SHA; rerun after any subsequent source changes.
- Physical-device validation on the target handset remains pending.
- Independent Android Keystore/SQLCipher/backup security review remains pending.
- User-facing encrypted backup file picker/save integration remains incomplete.
- Production-signed release artifact and final release gate remain pending.

## Exit criteria
A3.2 is complete only when the native gate, startup state machine, UI enrollment/unlock, migration handoff, unit tests, emulator lifecycle tests, and release-mode assertions all pass on one exact source SHA. A green web-bundle build alone does not satisfy this gate.