# MYFIN Local Business Accounts and Vault Isolation

## Status and scope

This design is the local-first Android account model. A registered MYFIN owner automatically receives one personal finance workspace. A business workspace is created only after the owner completes the in-app business registration flow. This document describes local registration and encrypted storage; it does not claim that a business has been registered with a government authority or synchronized to the MYFIN cloud.

## Account and workspace lifecycle

1. Local owner enrollment creates the owner identity and personal vault.
2. The personal finance database is initialized with the personal chart of accounts only.
3. The owner may register zero or more businesses from Profile.
4. Each business registration creates a registry row in the personal database with an owner ID, business ID, display/legal names, optional registration number, country, currency, password mode and provisioning status.
5. Each business receives a unique finance entity ID and its own SQLCipher database. The business chart is seeded only in that database.
6. Business registration is marked active only after the database migrations and chart initialization complete. Failed provisioning keeps its registry row so setup can be retried; it does not delete partial database artifacts.
7. The owner can switch between personal and registered business workspaces. A business is not selectable until its registry state is active.

## Storage boundaries

- Personal identity, profile settings and the business registry live in the encrypted personal database.
- Each registered business has a separate database named `myfin_business_<uuid>`.
- Each business database receives a distinct random 256-bit SQLCipher key. The key is wrapped by Android Keystore and stored under a database-specific preference key.
- Business database names are strictly validated before native key operations.
- Personal and business chart templates are different. A business entity ID is generated per registered business; account, journal, budget and savings-goal rows remain inside that business database.
- No business database is opened with a browser/localStorage fallback.

## Password policy

At registration the owner chooses one of two modes:

- **Personal password:** unlocking the local owner vault authorizes access to the business database.
- **Business-specific password:** the business database key is withheld by the native key-vault plugin until that business password is verified. A PBKDF2-HMAC-SHA256 derivation (600,000 iterations) is keyed through a device-only Android Keystore HMAC pepper; only a salted verifier is stored. The password itself is not persisted.

Business-specific password verification is rate-limited. Business unlock grants are process-memory only and are cleared whenever the owner vault locks. Foreground inactivity locks after five minutes without user interaction; Android backgrounding receives a five-minute native grace period, canceled when the Activity returns to the foreground. Process death still clears the in-memory session. The app must still require the business-specific password again after owner/process lock.

Password mode is selected at registration. Changing an existing business from personal-password to business-password mode (or the reverse) requires a verified key-policy migration and is not exposed as a setting yet.

## Legacy data protection

Earlier local-first builds could create a shared `business` entity inside `myfin_finance_v2`. This implementation does not delete, rewrite, or silently move those records. The legacy shared business ledger is not automatically converted to the new per-business vault model. A separate migration workflow must inventory its accounts, journal lines, budgets and savings goals, copy them transactionally to a new business database, verify counts and ledger hashes, and retain the source until the owner confirms the migration. This workflow is still required for existing users with legacy business records.

## Current boundaries and follow-up gates

- Local business registration and separate encrypted databases are implemented in this branch; emulator acceptance must pass before this is considered verified.
- Local membership is owner-only. Invitations, roles, multi-user access, cloud registration and synchronization require the governed API organization workflow and are not implied by local registration.
- Business database recovery/export is not yet integrated with the personal database recovery flow. Production readiness requires encrypted backup and restore for every database file, registry reconciliation, and fail-closed key-loss behavior. Global SQLCipher key rotation is blocked while business database files exist until a coordinated rotation can re-encrypt all files safely.
- Business password mode changes and legacy business-ledger migration require dedicated, audited workflows.
- Biometric unlock remains device-dependent and requires physical Android validation.
- The Amharic translation audit must cover every business, security, form, chart and error state before release.

## Security invariants

- Never create a business account automatically.
- Never claim per-business cryptographic key separation while the Capacitor SQLite integration uses one app-wide SQLCipher secret.
- Never store a business password in the registry, preferences, logs or plaintext database.
- Never replace a missing key when database artifacts exist.
- Never reset, delete or silently migrate existing finance data.
- Never mark a business active before its encrypted database and chart have been verified.
