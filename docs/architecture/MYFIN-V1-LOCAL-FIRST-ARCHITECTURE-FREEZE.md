# MYFIN v1.0 — Local-first cross-platform architecture freeze

**Record:** MYFIN-V1-A1-ARCH-001  
**Status:** FROZEN — product and architecture boundary for v1.0  
**Target platforms:** Android and Windows desktop  
**Release model:** Standalone, local-first, offline-capable; no production server required  
**Repository:** `akeayu/myfin`  
**Architecture baseline:** `45e4f723ec5167fa68dab07a7388e22b26e185f9`

## 1. Product decision

MYFIN v1.0 ships as two independently installable applications:
- Android: installable APK.
- Windows: signed desktop installer (EXE/MSIX; final packaging format selected during A3 after installer validation).

Both clients share one TypeScript financial domain, accounting rules, date/calendar logic, validation contracts, localization catalogue, design tokens and migration definitions. Each installation owns its own encrypted local database.

**No server is required to install, unlock, create workspaces, record or review finances, generate reports, or create and restore encrypted backups.** No cloud identity, email verification, subscription API, hosted PostgreSQL, SMTP, hosted AI, payment gateway or network activation is required by the v1.0 core.

## 2. Platform architecture

### Shared application layers

1. **Presentation:** shared responsive MYFIN design system and application views; platform-specific shell, navigation conventions and file-picker integration.
2. **Application services:** use cases for accounts, transactions, ledger posting/reversal, budgets, savings goals, reports, imports/exports and backup/restore.
3. **Domain:** integer-minor-unit money, currency validation, double-entry ledger, account rules, transaction idempotency, Ethiopian/Gregorian calendar conversion, business invariants.
4. **Persistence contracts:** platform-neutral repository interfaces, migration IDs/checksums and transaction boundaries.
5. **Platform adapters:** Android Keystore/SQLCipher/Capacitor SQLite; Windows DPAPI-protected key material/SQLCipher/native SQLite bridge.
6. **Local security:** device-local unlock, protected key storage, encrypted database, lock/timeout policy, secure backup/restore.

No UI module may directly access SQLite, native key APIs, Node APIs or network services. Renderer code must not receive raw database keys.

### Android

- Existing Capacitor application shell and native Android package are retained.
- SQLCipher remains mandatory for the local finance database.
- Android Keystore protects the per-installation database key; biometric/device credential may authorize key use but is not the only recovery mechanism.
- Android document picker / Storage Access Framework handles backup export and import.
- App-private database and sidecars remain excluded from Android Auto Backup and untrusted shared storage.
- Any missing, invalidated or mismatched key fails closed. No plaintext or newly generated replacement key may be used to open an existing database.

### Windows desktop

- Add an Electron desktop shell around the shared renderer and TypeScript application.
- Electron main process owns the native database connection and privileged OS operations.
- Renderer runs with `nodeIntegration: false`, `contextIsolation: true`, sandboxing enabled, strict Content Security Policy and a narrow typed preload IPC bridge.
- Use a Windows-compatible SQLCipher build/driver; verify cipher compatibility and integrity behavior in Windows CI before acceptance.
- Protect the database key with Windows DPAPI through Electron's OS-backed secure-storage facility. If secure storage is unavailable, refuse encrypted database access rather than falling back to plaintext or storing the key in renderer storage.
- Store the database under the user's application-data directory with restrictive ACLs; keep temporary, WAL, journal and backup artifacts within the protected application boundary.
- Main-process IPC exposes allowlisted repository operations only; never expose arbitrary SQL execution or raw key retrieval to the renderer.
- Windows file dialogs provide explicit backup save/open operations.

## 3. Local identity and workspace model

- Replace server-required sign-in for v1.0 with a local owner profile and local vault enrollment/unlock.
- The owner chooses a strong local unlock credential during first-run setup. Optional Windows Hello / Android biometric or device credential is a convenience gate over protected key material, not a cloud account.
- Personal and business workspaces remain separate within the local database and are scoped on every query and mutation.
- v1.0 is a single-device owner-operated product. Local business workspace records and local roles may be supported, but remote team invitations, multi-device collaboration and server-enforced organization membership are out of scope.
- Account-password reset and local database-key recovery are distinct. Losing both the local unlock credential and recovery material must never silently reset or bypass database encryption.

## 4. Data and financial integrity

- SQLite + SQLCipher on both platforms; one canonical migration sequence with checksum validation.
- Shared logical schema and stable IDs; platform-specific connection/key adapters only.
- All posted financial activity is represented by balanced, immutable double-entry journal entries.
- Corrections use linked reversals and replacement entries; posted history is never edited or deleted.
- Idempotency keys and payload hashes protect retry/replay behavior.
- Money uses integer minor units / exact decimal parsing; enforce signed 64-bit SQLite boundaries and avoid JavaScript floating-point arithmetic for balances.
- Store effective dates canonically as Gregorian ISO dates, with Ethiopian/Gregorian calendar provenance and algorithm version.
- ETB is the default currency. Currency metadata is explicit; no implicit foreign-exchange conversion or fabricated rates.
- Migrations must be forward-only and preserve existing user records. Legacy databases are inspected and backed up before any migration; no automatic destructive reset.

## 5. Offline v1.0 functional scope

### Core financial management — release required
- First-run local vault creation, unlock, lock, timeout and owner profile.
- Personal and business workspaces with strict data isolation.
- Chart of accounts for assets, liabilities, equity, income and expenses.
- Account creation, activation/deactivation, balances and account activity.
- Income, expense and transfer entry with categories, notes, dates and validation.
- Double-entry posting, idempotent retry, audit history and linked reversal workflow.
- Budgets, category spend tracking, limits and utilization.
- Savings goals and contributions.
- Dashboard, account balances, net worth, income/expense, cash-flow and category reports.
- Search, filtering, date ranges and transaction detail.
- Ethiopian and Gregorian date entry/display.
- Amharic default and English option; persistent light/dark appearance.
- Encrypted export/import, backup verification, recovery and safe restore.
- Local data integrity diagnostics and migration status.

### Complete financial workflows — required before final v1.0
- Recurring transaction templates, local schedules, due reminders and safe posting confirmation.
- Debt/loan, receivable and payable tracking with repayment/settlement history.
- CSV transaction import/export and PDF/CSV financial statements and reports.
- Custom account/category management, account activity and transaction search/filter.
- Multi-currency account balances with explicit currency labels; any exchange rate must be user-entered and auditable. No implicit or network-fetched conversion.
- Local audit history, linked corrections/reversals and configurable data export.
- Budget utilization, threshold alerts and savings-goal history.
- Complete first-run, lock/unlock, backup/restore, migration and restart workflows on both platforms.

Every item above is a v1.0 acceptance requirement, not a placeholder or a post-release promise. If an item cannot be completed and validated, v1.0 must not be declared feature-complete.

### Explicitly excluded from v1.0 core
- Hosted API, PostgreSQL, cloud account registration, email verification and remote password recovery.
- Online subscription checkout, live billing and server-sourced entitlements.
- Cloud synchronization, automatic multi-device merge and remote team collaboration.
- Remote IROKA/AI dependency, autonomous recommendations that post to the ledger, or automatic money movement.
- Internet-dependent activation, mandatory telemetry or analytics.
- Any plaintext database, backup or key-storage fallback.

The plan catalogue may be displayed as product information offline, but paid entitlements and checkout are not represented as active or verified. Optional online services may be considered only after v1.0 and must never disable local core workflows.

## 6. Backup and cross-device transfer

- Backup is an explicit user action and produces a versioned, authenticated encrypted package.
- Use a user-held recovery passphrase with a reviewed KDF and authenticated encryption; bind format version, schema version and metadata to the authenticated payload.
- Include financial records, account structures, categories, settings, journal history and migration metadata.
- Validate the complete backup before restore; wrong passphrase, tampering, unsupported versions and malformed payloads fail closed.
- Restore to a new database first, run migrations and integrity checks, then allow an explicit user-confirmed replacement/import workflow.
- Never overwrite a live ledger silently. Preserve a pre-restore recovery copy.
- Android and Windows can transfer a backup file manually. This is portable backup/restore, not automatic synchronization.

## 7. UI and design system

- Premium, distinctive MYFIN identity; coherent responsive layouts for mobile and desktop.
- Amharic-first typography with reliable Ethiopic font fallback; English localization.
- Light and dark themes, accessible contrast, keyboard navigation on Windows, touch-friendly Android controls.
- Shared tokens for color, typography, spacing, radius, elevation, iconography and motion.
- Desktop navigation/sidebar and multi-column dashboard; mobile bottom navigation and compact responsive cards.
- Consistent data tables, forms, empty/error/loading states, confirmations and success feedback.
- Financial charts must be legible, accurately labelled, keyboard/screen-reader accessible and based only on local ledger data.
- No decorative dashboard numbers or sample transactions in production builds.

## 8. Security and release acceptance

- SQLCipher encryption at rest is mandatory on both platforms.
- Android key material is Keystore protected; Windows key material is DPAPI protected.
- Verify database headers, wrong-key rejection, cipher integrity, SQLite integrity, WAL/journal/temp files, crash recovery and key-loss behavior.
- Test interrupted writes, migration rollback, backup export/import, wrong passphrases, tampered backups and restore interruption.
- Test platform key rotation and recovery; no key rotation is accepted without reopening and integrity-checking the actual database.
- Validate package signatures, installer identity, permissions, auto-backup exclusions and file-system ACLs.
- No production claim from unit tests or emulator-only evidence. Require Android handset acceptance and Windows host acceptance.
- Exact-SHA builds and artifact hashes are required for both platforms.
- Synthetic CI fixtures must use isolated package IDs and isolated databases; never contaminate normal release builds.

## 9. Release gates and phase boundaries

- **A1 (this record):** product/platform architecture frozen.
- **A2:** repository and feature/security/UI gap audit; preserve existing working implementation.
- **A3:** implement shared local-first bootstrap, Windows shell/adapter, Android local unlock, finance UI/feature completion and secure backup flows.
- **A4:** exact-SHA type/unit/integration tests, Android emulator + physical handset, Windows build + install + restart + data/backup acceptance, security review and artifact inspection.
- **A5:** publish v1.0 APK and Windows installer with release notes and SHA-256 checksums. No server deployment.

## 10. Change control

Any change to platform targets, local-only operation, encryption requirements, financial integrity rules, or v1.0 release boundary requires an explicit architecture decision record. Keep this work on a dedicated feature/docs branch; do not alter `main`, merge the existing draft PR, deploy a server, or activate paid services as part of A1/A2.
