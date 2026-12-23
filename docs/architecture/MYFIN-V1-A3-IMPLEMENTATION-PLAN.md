# MYFIN v1.0 — A3 implementation execution plan

**Record:** MYFIN-V1-A3-PLAN-001  
**Status:** Approved execution baseline; implementation branch opened  
**Branch:** `feat/v1-local-first-android-windows`  
**Parent:** `docs/a1-myfin-v1-local-first-freeze`  
**Architecture:** `docs/architecture/MYFIN-V1-LOCAL-FIRST-ARCHITECTURE-FREEZE.md`  
**Audit:** `docs/architecture/MYFIN-V1-A2-REPOSITORY-AUDIT.md`

## Objective

Deliver an independently installable Android APK and Windows desktop application using the shared MYFIN financial domain and local encrypted storage. No hosted server, API, cloud identity, PostgreSQL, SMTP, billing, or internet connection may be required for core finance workflows.

## Guardrails

- Work only on this feature branch until exact-SHA acceptance is complete.
- Keep PR #17 draft and unmerged; do not change `main`.
- Preserve existing ledger, migration, SQLCipher, Keystore, backup, calendar and finance-service invariants.
- Do not remove server modules merely because they are excluded from the local product. Decouple at composition/build boundaries.
- Never ship CI/preview auth bypasses or plaintext fallback.
- Never silently reset or overwrite an existing encrypted database.
- Do not mark an acceptance gate complete without executed test/build evidence on the recorded SHA.

## A3.1 — Local-first application composition (P0)

1. Define platform-neutral contracts for local identity, database-key provider, encrypted database connection and backup file access.
2. Keep Android implementations bound to Android Keystore + SQLCipher.
3. Introduce production local-owner enrollment/unlock with explicit credential derivation, attempt throttling, session lock/timeout and safe recovery envelope.
4. Remove remote API as a boot prerequisite for local core. Remote API adapters may remain optional and disabled by default.
5. Ensure app startup never enters preview/CI authentication paths in a release build.
6. Add isolated local-first composition tests: first run, unlock, wrong credential, lock/restart, no network and existing database preservation.

**Exit:** Android can initialize and reopen an encrypted local workspace with network disabled; no API endpoint configured.

## A3.2 — Windows desktop platform (P0)

1. Add Electron main process, preload and secure BrowserWindow configuration.
2. Add strict Content Security Policy, context isolation, sandbox and disabled renderer Node integration.
3. Expose a narrow typed IPC contract; no arbitrary SQL, filesystem path traversal or key access from renderer.
4. Add Windows SQLCipher connection adapter and DPAPI-backed key provider.
5. Add app-data database location with restrictive ACL expectations, safe close/checkpoint and crash recovery.
6. Add native open/save dialogs for encrypted backup packages.
7. Add Windows package/installer configuration and clean install/upgrade/restart/uninstall test plan.

**Exit:** Windows installer builds, launches offline, enrolls/unlocks local vault, creates and reopens encrypted financial records.

## A3.3 — Shared financial workflows (P0)

1. Verify chart of accounts, account lifecycle, account balances and workspace isolation.
2. Complete transaction create/edit-draft/post/detail/search/filter workflows.
3. Enforce immutable posted journal entries; corrections must be linked reversal + replacement.
4. Verify balanced debit/credit journals, idempotency and atomic failure behavior.
5. Complete budget periods, category utilization, savings goals and contribution history.
6. Complete reports: income/expense, cash flow, account activity, category breakdown and net worth.
7. Validate ETB exact arithmetic and explicit currency boundaries; never infer exchange rates.
8. Expand Ethiopian calendar conversion regression including leap year and Pagume boundaries.

**Exit:** every core workflow is tested end-to-end from UI command through service and local database to restart persistence.

## A3.4 — Encrypted backup and portability (P0)

1. Connect Android Storage Access Framework and Windows file dialogs to the existing encrypted backup format.
2. Version the package, KDF parameters, cipher metadata, schema and migration checksums.
3. Verify wrong passphrase and tampered package rejection.
4. Restore to a new isolated database, migrate and run SQLite/SQLCipher integrity checks before activation.
5. Require explicit confirmation and create pre-restore recovery copy before replacement.
6. Test Android-to-Windows and Windows-to-Android restore with a synthetic finance fixture.

**Exit:** cross-platform encrypted backup transfer succeeds and preserves ledger balances, journal hashes, dates and identifiers.

## A3.5 — Advanced UI and accessibility (P0)

1. Extract shared design tokens and components from the existing mobile-first shell.
2. Add Windows desktop navigation/sidebar, desktop header, responsive dashboard grid and accessible tables.
3. Refine Android navigation, touch targets, financial forms and compact dashboards.
4. Complete dashboard charts and drill-downs using persisted local ledger data only.
5. Finish account, transaction, budget, goal, report, backup and security screens.
6. Complete Amharic/English parity, Ethiopic font fallback, calendar/currency formatting, light/dark themes, keyboard and screen-reader labels.
7. Remove production sample/demo data and preview-only visual affordances.

**Exit:** no dead navigation, placeholder buttons, fake metrics or unhandled primary actions in release builds.

## A3.6 — CI, packaging and release hardening (P0)

- Add exact-SHA Android type/unit/build/emulator workflow.
- Add Windows type/unit/build/installer/smoke workflow on GitHub-hosted Windows runner.
- Add cross-platform SQLite/SQLCipher and backup compatibility matrix.
- Add dependency audit, license inventory, artifact inspection and SHA-256 manifest.
- Use pinned dependency lockfile and cache-safe CI retry strategy; Maven rate limits must not be mistaken for source defects.
- Require Android physical-device verification and Windows host install/restart/backup verification before A4 closure.

## A3.7 — P1 feature completion

Recurring templates/local reminders, debt/loan tracking, PDF/CSV exports and expanded audit/search are included only when the complete workflow and tests can be finished without jeopardizing P0 integrity and release gates. Any deferred feature must be explicitly listed in v1.0 release notes; no visible placeholder may imply it is operational.

## Required evidence for every implementation slice

- Exact parent and resulting commit SHA.
- Files changed and rationale.
- Typecheck and focused tests.
- Full relevant workflow run IDs and terminal status.
- Complete logs, JUnit and skipped-test inventory.
- APK/Windows installer artifact existence, size, checksum and metadata.
- No claims based on unexecuted tests or a different SHA.

## Current A3 status

- Execution branch created.
- A1 and A2 records present in parent history.
- No production code changed yet in this branch.
- First implementation slice: local-first application composition and security contracts; Windows shell follows after contracts are reviewed by tests.
