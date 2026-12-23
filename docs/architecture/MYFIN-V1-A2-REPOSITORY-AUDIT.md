# MYFIN v1.0 — A2 repository and release-gap audit

**Record:** MYFIN-V1-A2-AUDIT-001  
**Status:** Repository baseline reconciled; implementation gaps identified  
**Audit date:** 2026-12-14  
**Repository:** `akeayu/myfin`  
**Audited candidate:** PR #17 head `45e4f723ec5167fa68dab07a7388e22b26e185f9`  
**Default branch:** `main` at `b34ae18b64b9292f9b014b708e5123a68e4dcf5b`

## 1. Executive disposition

The repository contains a meaningful Android-first financial application foundation: a TypeScript finance domain, SQLite migrations, SQLCipher/Android Keystore integration, a double-entry ledger, account and transaction services, budgets, savings goals, Ethiopian/Gregorian calendar support, Amharic/English localization, encrypted backup primitives, and CI acceptance infrastructure.

It is **not yet a standalone Android + Windows v1.0 product**.

The current application bootstrap is Android-only and the normal authentication path requires a configured remote MYFIN API. The Windows desktop shell, Windows SQLCipher/key adapter, local owner enrollment/unlock, and cross-platform release pipeline do not exist in the audited candidate. The backup primitives are not yet a complete user-facing file import/export workflow. The current UI is a compact mobile-first shell, not a finished responsive desktop and advanced finance experience.

**A1 architecture is frozen separately in `MYFIN-V1-LOCAL-FIRST-ARCHITECTURE-FREEZE.md`. No implementation changes, merge, production deployment or server provisioning were made during this audit.**

## 2. Repository and branch reconciliation

| Item | Audited state |
|---|---|
| Repository | `akeayu/myfin` |
| Default branch | `main` |
| Main SHA | `b34ae18b64b9292f9b014b708e5123a68e4dcf5b` |
| Product candidate | PR #17, `feat/a3-complete-product-foundation` |
| PR head SHA | `45e4f723ec5167fa68dab07a7388e22b26e185f9` |
| PR base | `feat/a3-integrated-full-app-account-transactions` |
| PR state | Open, draft, unmerged |
| Branch protection | Not enabled on `main` |
| Candidate package version | `0.1.0` |
| Node engine | `>=22` |

PR #17 is not based on `main`; its base is an earlier feature branch at `03fb3e8358e17caeb90259a59965f137c9cb79c7`. The default branch currently contains only a minimal README and workflow directory. Therefore, the product candidate is not yet integrated into the default branch and must not be described as a published release.

PR #17's current description includes production API, PostgreSQL identity, SMTP delivery, subscription/billing and future cloud synchronization. These are outside the frozen v1.0 local-only core. Keep that server work isolated; do not let it become a build or runtime dependency of the local-first release.

## 3. Existing implementation inventory

### Financial domain and persistence

- `src/domain/money.ts`: exact money parsing and currency helpers.
- `src/calendar/ethiopian.ts`: Ethiopian/Gregorian conversion.
- `src/ledger/ledger.ts` and `posting-service.ts`: journal validation, balanced posting, immutable posted entries, content hashing and idempotency.
- `src/finance/finance-service.ts`: personal/business entities, chart of accounts, balances, income/expense/transfer commands and durable command recovery.
- `src/finance/budget-service.ts`: budgets, savings goals and contributions.
- `src/storage/capacitor.ts`, `src/storage/sqlite.ts`: SQLite adapters, migration handling and transactional access.
- Migrations `001`–`005`: finance/outbox, leases, command receipts, account lifecycle, budgets/goals/settings.
- `src/offline/*`: durable outbox and retry/lease primitives.

### Android encryption and backup

- `native/android/MyfinKeyVaultPlugin.java` and `MyfinSessionVaultPlugin.java`.
- `src/security/android-keystore.ts`: Android Keystore database-key lifecycle, recovery envelope and integrity verification.
- `src/security/key-rotation.ts`: staged SQLCipher key rotation and startup reconciliation.
- `src/security/encrypted-backup.ts`: authenticated encrypted logical backup package, passphrase KDF and restore validation.
- `scripts/patch-android-manifest.mjs`: Android manifest/backup hardening.
- SQLCipher remains mandatory in the Android adapter; missing keys and failed database verification are fail-closed.

### Existing product UI

The application currently exposes Dashboard, Transactions, Accounts, Budgets, Reports, Settings, Profile, Subscriptions and About. It supports Amharic default, English selection, light/dark preferences, Ethiopian/Gregorian date entry, personal/business workspace selection, income/expense categories and basic financial summaries.

### Existing backend/server code

The candidate also contains `src/server.ts`, PostgreSQL runtime, HTTP API/client, identity, organization and subscription services, backend migrations, PostgreSQL integration tests and SMTP/Brevo delivery adapters. The package includes `pg`, `nodemailer` and Argon2 dependencies. This is a separate server-oriented capability and must be decoupled from the offline core's runtime and release build.

## 4. Critical platform blockers

### P0 — Android local-only launch

- `app/main.ts` calls `startAuthentication()` and the normal app requires `VITE_MYFIN_API_BASE_URL`.
- With an empty endpoint, login and registration are deliberately disabled.
- The only current auth bypasses are preview and CI acceptance profiles; neither is an acceptable production local-owner security model.
- `boot()` explicitly rejects any platform other than native Android.
- `AndroidKeystoreSecretProvider` explicitly rejects non-Android execution.

**Required:** implement local owner enrollment/unlock and platform-neutral app bootstrap. Keep remote identity as a future optional adapter only; it must not gate v1.0 local financial use.

### P0 — Windows desktop is absent

- No Electron or Windows desktop shell is present in the repository root.
- No Windows native SQLCipher adapter, DPAPI-protected key provider, typed preload bridge, Windows installer configuration or Windows acceptance workflow was found.
- Existing package scripts only build Android/Vite targets and optional API tests.

**Required:** add Electron main/preload shell, secure renderer configuration, native SQLCipher persistence, Windows DPAPI key protection, Windows backup file dialogs and installer packaging. Reuse shared renderer/domain code; do not expose arbitrary SQL or key material to renderer JavaScript.

### P0 — Platform-neutral storage/security contracts

The existing storage contract and Android adapter are useful foundations, but key management is coupled to Android Keystore and backup service types are coupled to AndroidKeystoreSecretProvider. Generalize interfaces for Android Keystore and Windows DPAPI while retaining platform-specific fail-closed implementations.

Do not substitute browser localStorage, plaintext SQLite or an unencrypted JSON export.

## 5. Financial feature gaps

| Area | Existing baseline | v1.0 disposition |
|---|---|---|
| Accounts | Five account classes, basic account creation/deactivation, balances | Complete account lifecycle, account details and transaction history |
| Transactions | Income, expense, transfer; local ledger posting and idempotency | Search/filter/detail, safe corrections/reversals, robust forms and audit trail |
| Double-entry | Core journal and immutability invariants | Verify reversal linkage/account inversion and all release invariants |
| Budgets | Basic create/list and spend tracking | Period views, category limits, utilization and alerts |
| Savings goals | Create/list/contributions | Goal history, progress and safe corrections |
| Reports | Basic totals and income/expense summaries | Date-range reports, cash flow, net worth, category/account reports, PDF/CSV export |
| Calendar | Ethiopian/Gregorian conversion and date provenance | Broader boundary/leap/Pagume regression and UI validation |
| Multi-currency | Currency code and per-account currency fields | Explicit currency support; no implied FX conversion |
| Recurring items | Not found in current product UI/domain inventory | P0: implement local recurring templates/reminders and safe posting confirmation |
| Debt/loans | Basic liability/receivable account types only | P0: implement debt/loan, receivable/payable and repayment/settlement history |
| Import/export | Encrypted backup service primitives | P0: user-facing encrypted backup file workflow plus CSV transaction import/export and PDF/CSV reports |
| Search/audit | Journal history and command receipts foundations | P0: search/filter, audit history and visible correction lineage |
| Business workflows | Local business workspace | No remote invitations/collaboration in local-only v1.0 |

A visible page or database table is not sufficient evidence that a complete user workflow exists. Each release feature must be verified from UI action through service, database transaction and restart persistence.

## 6. UI and design audit

The existing UI is a single HTML document with a large TypeScript controller. Its CSS is mobile-first, uses a narrow `max-width:720px` application container and fixed bottom navigation. Light/dark styling and some responsive rules exist, but this is not a completed desktop experience.

Required design work:
- Establish shared design tokens, typography, spacing, elevation, icon and motion systems.
- Add a true Windows desktop layout with sidebar navigation, desktop header, responsive multi-column dashboard, keyboard shortcuts and accessible data tables.
- Improve Android hierarchy, bottom navigation, touch targets and screen density.
- Upgrade dashboard to accurate local-ledger metrics, useful date filters, trends and drill-down charts.
- Complete account, transaction, budget, goal and report detail screens; add empty/loading/error/confirmation states.
- Audit Amharic/English parity, Ethiopic font rendering, truncation and date/number formatting across all screens.
- Add accessibility checks for contrast, focus, keyboard navigation and screen-reader labels.
- Ensure preview/acceptance-only copy and bypass paths never ship in release builds.

## 7. Backup, recovery and security gaps

The existing encrypted backup service is a promising primitive, not a complete user-facing backup product. The independent-review preparation document explicitly records that file picker/save-to-location integration is missing and that the independent review has not been performed.

Outstanding:
1. Integrate Android Storage Access Framework and Windows file dialogs.
2. Define cross-platform backup schema/version compatibility and recovery metadata.
3. Test complete logical export/import, schema/trigger/index preservation and exact integer precision.
4. Validate restore to a new database, pre-restore copy, failure cleanup and crash interruption.
5. Verify Android database, WAL, SHM, rollback journal, temporary files and auto-backup exclusions on physical hardware.
6. Implement and verify Windows DPAPI key protection, database ACLs and SQLCipher behavior.
7. Test missing key, key invalidation, wrong passphrase, corrupted/tampered backup and key rotation.
8. Complete independent security review with exact reviewed SHA, test evidence and findings.
9. Keep account recovery separate from local database-key recovery.

## 8. Exact-SHA CI evidence inspected

### Current PR head: `45e4f723ec5167fa68dab07a7388e22b26e185f9`

| Run | Workflow | Result | Inspection |
|---|---|---|---|
| `49187224844` | PostgreSQL backend integration | SUCCESS | Job completed |
| `49187224749` | Android package/emulator acceptance | FAILURE | Full job steps and log inspected |

The Android workflow passed checkout and exact-SHA assertion, Node 22/Java 21 setup, dependency installation, typecheck/unit tests, web bundle build and native project generation. APK assembly failed because Maven Central returned HTTP 429 for multiple Gradle dependencies. The workflow then skipped package contract verification, KVM preflight, emulator install/launch, process-restart acceptance, normal-auth APK build and UI-preview APK build. Its uploaded artifact is only 224 bytes and contains no usable APK.

This is an external dependency-rate-limit failure, not a proven source compilation or encryption defect. However, the current candidate has no passing Android package/emulator evidence.

The backend integration workflow passed, but it validates server-oriented PostgreSQL/SMTP behavior and is not a v1.0 local-only acceptance test.

### Earlier exact-SHA evidence

The prior integrated commit `03fb3e8358e17caeb90259a59965f137c9cb79c7` had successful full-app Android acceptance run `49048969153`, including emulator encrypted-storage/process-restart acceptance and APK artifact upload. This is historical evidence for that exact older SHA only; it does not certify the newer PR head or Windows.

## 9. Test inventory

Sixteen test files are present, covering core domain, finance service, Capacitor adapter, SQLite persistence/integrity, encrypted backup, key rotation, platform contracts, HTTP client/API, identity, organization, subscriptions, PostgreSQL runtime and SMTP/Brevo delivery.

The test inventory is a good foundation, but current coverage is platform-asymmetric:
- Android native/Keystore acceptance exists; Windows acceptance does not.
- Unit and SQLite tests do not replace physical-device storage/sidecar review.
- Backup service tests do not prove user-facing file picker or full cross-platform restore.
- No Windows installer, install/upgrade/uninstall, restart, ACL or DPAPI acceptance evidence exists.
- The latest Android workflow failure skipped the emulator stage.

## 10. Prioritized implementation plan

### P0 — Required before v1.0 candidate build
1. Keep local-only v1.0 core isolated from server/API and billing code.
2. Introduce platform-neutral storage, key-vault, backup and local-identity contracts.
3. Implement Android local owner enrollment/unlock without remote API dependency.
4. Implement Windows Electron shell, SQLCipher adapter and DPAPI key provider.
5. Port shared database migrations and test identical finance invariants on both platforms.
6. Complete financial transaction correction/reversal, account lifecycle and core reports.
7. Implement complete encrypted backup export/import/restore UI on both platforms.
8. Complete advanced responsive UI and Amharic/English accessibility audit.
9. Build exact-SHA Android and Windows CI acceptance workflows.

### P1 — Quality and depth improvements within the v1.0 build
- Enhanced report visualizations and comparison periods.
- Advanced budget alerts and forecasting.
- Expanded account reconciliation and bulk categorization.
- Additional accessibility, localization and performance hardening.

### P2 — Post-v1.0 or optional modules
- Cloud sync, online identity, hosted subscriptions/payments, remote teams and IROKA cloud intelligence.

## 11. Audit exit criteria

A2 may close only after:
- The A1 architecture freeze is recorded.
- Existing local finance/security modules are mapped to the frozen architecture.
- All server-only dependencies are identified and separated from the local app build.
- Android and Windows missing components are tracked with testable acceptance criteria.
- Legacy database preservation/migration policy is explicit.
- No destructive migration, merge or release action is performed without exact-SHA evidence and approval.

**Disposition:** The architecture and repository baseline are now reconciled. The product is not release-ready. Proceed to A3 implementation on a dedicated branch after the audit record is reviewed; keep PR #17 draft and unmerged.
