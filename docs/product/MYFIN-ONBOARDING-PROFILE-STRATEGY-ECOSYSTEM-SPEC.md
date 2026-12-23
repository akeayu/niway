# MYFIN Onboarding, Profile, Reporting and Ecosystem Enhancement

**Baseline:** `9c7f74c2d156bbab0642c49ab0a592b2a4f6806c`  
**Implementation branch:** `feat/onboarding-ethiopian-profile-reports-integrations`  
**Status:** Enhancement specification and domain foundations; UI wiring and end-to-end acceptance remain in progress.

## Product flow

1. First launch presents an animated MYFIN welcome experience with an abstract, restrained finance-inspired background.
2. The user chooses Amharic or English before tutorial content is displayed.
3. A short, skippable, replayable tutorial explains personal finance, business workspaces, double-entry records, reports, privacy, encryption, backup recovery and integrations.
4. The user continues to a registration form.
5. Registration collects first name, father's name, last name, email, phone number, sex, date of birth, language and local unlock password.
6. For local-first enrollment, the personal profile is stored in the encrypted local SQLCipher database. It is not represented as remotely verified until a configured MYFIN API performs email/phone verification and account creation.
7. The local unlock password is passed directly to the native Android owner vault and is never written into profile settings, logs, backups as plaintext, or JavaScript storage.

## Registration and profile data

- Required profile fields: first name, father's name, last name, email, phone, sex and date of birth.
- Date-of-birth entry supports E.C. by default and a user-selectable G.C. mode.
- E.C. month selectors show the thirteen Amharic month names, including Pagume. Day limits follow the E.C. leap-year rule.
- Store a validated canonical Gregorian date for calculations plus the user's original calendar system and entered year/month/day for faithful display.
- Personal profile management supports viewing and editing identity details, contact information, language, calendar, photo, security preferences, accessibility, notifications, privacy and data portability.
- Do not collect or infer fields not needed for the stated product purpose.

## Calendar and reporting

- E.C. is the default calendar across first-run forms, reports and transaction entry; G.C. remains a user-selectable display/input mode.
- Ledger effective dates remain canonical Gregorian ISO dates. Calendar labels and the original entered representation are metadata, not a mutation of historical ledger dates.
- Amharic calendar month names: መስከረም, ጥቅምት, ኅዳር, ታኅሣሥ, ጥር, የካቲት, መጋቢት, ሚያዝያ, ግንቦት, ሰኔ, ሐምሌ, ነሐሴ, ጳጉሜን.
- Reporting periods: daily, weekly, monthly, quarterly and annual. Reports are derived from posted ledger transactions and retain entity, currency, date and reversal semantics.
- A five-year strategic plan is user-authored, with measurable objectives, baselines, target values, units, milestones and review cadence.
- Daily practices are user-defined commitments. Actual completions are compared with the planned cadence and strategic objectives; MYFIN must not invent targets or claim a causal link between daily activity and financial outcomes.

## Security, backup and restore

- All personal and business financial records, profile fields and settings remain in SQLCipher databases protected by Android Keystore-managed keys.
- Portable backup uses authenticated encryption, a strong user-held recovery secret and an explicit file export action.
- Import requires the correct decryption secret and integrity verification. Wrong-key, tampered, truncated, unsupported-version and duplicate-database imports fail closed.
- Restore must never overwrite an existing live database silently. Provide a preview, destination selection, explicit confirmation and a recoverable rollback path before enabling replacement workflows.
- A user-held recovery secret is essential: loss of the key material means MYFIN cannot decrypt the backup. MYFIN cannot recover it server-side.
- Test fresh-install restore on a second device, including SQLCipher integrity verification and record-count/hash reconciliation.

## Ecosystem integration governance

| Application | Intended role | Current state |
|---|---|---|
| IROKA | Financial intelligence, trend analysis, proposals and guided actions | Typed contract exists; live connection/authentication and UI consent flow remain |
| ARNA ONE Launcher | Launch connected ARNA apps and share approved context | Planned; must remain separate from MYFIN identity/data boundaries |
| MYFIN Calculator | Financial calculations and planning utilities | Not yet implemented |
| AEGIS ONE | Security status and security workflow integration | External integration; requires a reviewed API contract |

- Integrations are opt-in, least-privilege and revocable.
- IROKA receives only the minimum scoped data necessary for a stated purpose.
- IROKA can propose categorization or budget changes but cannot post, transfer, delete or alter financial records without explicit user approval.
- No app is shown as connected until authentication, consent, capability negotiation and a health check succeed.
- No placeholder URL, fake connection state or unsupported cross-app permission is permitted.

## Header and navigation

- Remove the vault-lock action from the persistent header.
- Place lock, session, PIN and biometric controls under Profile → Security.
- The header becomes a clear brand/workspace context area with profile avatar, notification entry and workspace switcher.
- Profile becomes a complete management hub with identity, preferences, security, integrations, backup/restore, accessibility and account controls.

## Delivery phases and acceptance

### A3.1 — First-run experience and identity
- Animated welcome, language selection, tutorial and transition to registration.
- Complete local registration fields and secure profile persistence.
- E.C.-first date-of-birth selector with named Amharic months and G.C. toggle.
- Profile edit/view management and lock relocation.

### A3.2 — Reports and strategic management
- Daily, weekly, monthly, quarterly and annual reporting controls.
- Date-range-correct ledger aggregation, currency separation, reversals and drill-down.
- Five-year plan creation, objectives, milestones, daily practice logs and actual-vs-plan dashboard.

### A3.3 — Data portability
- UI for encrypted export/import using existing backup service.
- Android Storage Access Framework file picker.
- Recovery-key confirmation, import preview, tamper/wrong-key rejection and no-overwrite guarantee.

### A3.4 — Ecosystem and product shell
- IROKA connection, scope consent and proposal approval.
- ARNA ONE launcher registration, Calculator (after its implementation), AEGIS ONE reviewed integration.
- Unified header, profile hub, navigation and motion/accessibility polish.

### Release gates
- Typecheck, unit and native Android build on the exact source SHA.
- First-install tutorial, registration validation, persistence and restart tests.
- E.C./G.C. boundary and leap-year tests, including Pagume 5/6 days.
- Five reporting-period fixtures and five-year objective comparison tests.
- Backup restore on a clean second database/device with wrong-key and tamper cases.
- Integration scope, consent, revocation and human-approval tests.
- Physical-device review in Amharic and English at small and large display sizes.
- No production deployment or merge until the owner approves the release gate.
