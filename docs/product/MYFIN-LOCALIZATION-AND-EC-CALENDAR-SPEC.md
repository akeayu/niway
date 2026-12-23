# MYFIN Localization and Ethiopian Calendar Specification

**Product:** MYFIN  
**Target locales:** Amharic (am-ET) and English (en-ET)  
**Calendar systems:** Ethiopian Calendar (E.C.) and Gregorian Calendar (G.C.)  
**Status:** Product specification; implementation and acceptance remain open.

## 1. Objectives

Deliver complete, consistent localization across personal and business finance, security, accounting, notifications, invoices, reports, exports and recovery. E.C. and G.C. must be first-class date representations without changing the canonical ledger date or weakening date-boundary correctness.

## 2. Translation architecture

Replace ad-hoc runtime string replacement as the primary mechanism with a centralized typed catalog:
- Stable translation keys grouped by domain and screen.
- Separate Amharic and English resource files.
- Compile-time key parity checks and missing-key CI failure.
- Parameter interpolation, plural forms and context-aware labels.
- Explicit fallback policy; never silently leave untranslated user-facing text in a mixed-language screen.
- Locale-aware number, currency, date and percentage formatting.
- Consistent terminology glossary for personal finance, double-entry accounting, business finance, taxes and security.
- Preserve user-selected language across restart and restore.

Translation resources must include static HTML, dynamic JavaScript templates, native Android strings, accessibility labels, validation errors, system prompts, notifications, PDF/CSV/XLSX output and share-sheet descriptions.

## 3. Required screen inventory

- Onboarding, login, registration, email verification and account recovery.
- PIN, biometric enrollment/unlock, owner lock and business-vault password flows.
- Dashboard, personal and business workspace switching.
- Accounts, account balances, income, expenses, transfers and transaction details.
- Budgets, savings goals and reports.
- Customers, suppliers, receivables and payables.
- Scheduled payments, recurring templates and payment history.
- Invoices, receipts, credit notes and statements.
- Central notification center and notification preferences.
- Backup, restore, export, import and recovery.
- Profile, subscriptions, settings, support and About.
- Empty states, loading states, offline states, errors, confirmations and destructive-action warnings.

## 4. Ethiopian Calendar behavior

- Preserve ISO Gregorian YYYY-MM-DD as the canonical effective-date representation in ledger records.
- Persist the selected calendar system and, where needed, the original user-entered calendar representation and algorithm/version metadata.
- Support Ethiopian 13-month structure, Pagume 5/6-day rules and leap-year boundaries.
- Convert and display E.C. and G.C. consistently in forms, reports, invoice dates, reminders and exports.
- Recurring schedules must declare their calendar basis (E.C. or G.C.) and define month-end behavior where a target day does not exist.
- Use Africa/Addis_Ababa for local-day boundaries; avoid UTC/local-midnight drift.
- Keep accounting effective date distinct from recorded timestamp and payment execution timestamp.
- Holiday and working-day calendars require a maintained authoritative source and effective-date/version metadata; do not hard-code unverified holiday assumptions.

## 5. Financial terminology and formatting

- Maintain an approved bilingual glossary for debit, credit, asset, liability, equity, revenue, expense, receivable, payable, reconciliation, invoice, tax and reversal.
- Format ETB and foreign currencies without rounding stored minor-unit amounts.
- Display negative balances and debit/credit signs consistently.
- Preserve currency codes in exports and reports.
- Use accessible Ethiopic fonts and test line wrapping, numerals, punctuation and mixed Amharic/Latin text.

## 6. Acceptance criteria

- [ ] Every visible string has a translation key and both locale values, except explicitly approved brand names/codes.
- [ ] CI fails on missing or unused translation keys where appropriate.
- [ ] No English-only errors, security prompts, accessibility labels or notification text in Amharic mode.
- [ ] No clipping, overlap or unreadable text on supported handset sizes.
- [ ] Calendar conversion round-trip and boundary tests cover E.C. New Year, Pagume, leap years, month ends and G.C. year boundaries.
- [ ] Scheduled dates and invoice due dates survive restart and export/import without drift.
- [ ] PDF, CSV and XLSX output render correctly in both languages.
- [ ] Physical-device review completed in Amharic and English.

## 7. Out of scope without a separate approved source

Official holidays, tax rates, VAT/withholding rules and statutory invoice requirements must be configurable and reviewed against authoritative Ethiopian sources before being presented as legal compliance.