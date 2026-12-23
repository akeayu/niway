# MYFIN

MYFIN is an Ethiopia-first personal and business finance application built around encrypted local records, double-entry accounting, budgeting, reporting and organization access.

## Current A3 application capabilities

- MYFIN brand mark across the app header, authentication shell, splash screen, favicon and Android launcher icon.
- Responsive light and dark UI themes.
- Amharic and English language selection, with Amharic as the default.
- Ethiopian and Gregorian (G.C.) transaction calendars. Ledger dates remain canonical Gregorian dates and preserve the calendar system used for entry.
- Login, registration and account-recovery screens.
- About, settings, configuration, security and subscription pages.
- Subscription catalogue and feature comparison for Free, Personal Pro, Business Pro, Enterprise and the optional IROKA package.
- Separate income and expense category lists. “Add new” opens an in-app modal and saves the category in encrypted local settings.
- Posting a transaction maps its category to a matching income or expense chart-of-accounts account.
- Basic chart of accounts grouped by Assets, Liabilities, Equity, Income and Expenses.

## Android build profiles

The Android workflow produces three intentionally separate debug packages:

| Package | Application ID | Local database | Purpose |
|---|---|---|---|
| Normal authentication build | `com.myfin.app` | `myfin_finance_v2` | Normal login/registration/recovery path; no acceptance bypass |
| Empty-data UI preview | `com.myfin.app.preview` | `myfin_finance_preview` | Physical UI and local finance workflow review; no seeded transactions |
| CI acceptance build | `com.myfin.app.acceptance` | `myfin_finance_acceptance` | Automated synthetic transaction, first-install and process-restart acceptance only |

**Do not use the CI acceptance APK for personal or business records.** Its synthetic transactions are test fixtures. The empty-data preview starts with no transactions; it creates only the system chart-of-accounts rows needed to use the accounting UI. Those rows have zero balances and are not sample transactions.

The older `myfin_finance` database is not loaded by the current normal app and is not deleted. It is left untouched so any prior local data can be reviewed before a deliberate migration. The new normal app starts with `myfin_finance_v2`.

## Accounting and calendar rules

- Account codes follow the basic 1xxx–5xxx class convention: Assets, Liabilities, Equity, Income and Expenses.
- Default accounts include cash, bank, receivables, inventory, equipment, payables, loans, owner capital, retained earnings, sales/service/other income, cost of sales, salaries, rent, utilities, transport and other expenses.
- Missing standard accounts are backfilled by code without duplicating existing user accounts.
- Custom income/expense categories become dedicated CoA accounts when the first transaction is posted under that category.
- Ethiopian dates are converted to canonical Gregorian dates before posting; the journal stores the selected calendar and algorithm version.
- User settings and custom category lists are stored in the SQLCipher database protected by the Android Keystore key provider.

## Release gate

The normal-auth build currently has no `VITE_MYFIN_API_BASE_URL` value in the CI environment. Therefore login, registration, email verification and account recovery cannot complete against a live API yet. Subscription prices are also unset in the catalogue, and checkout remains disabled until a billing provider and verified prices are configured.

The generated APKs are debug-signed. Production signing, API/email/billing configuration, independent SQLCipher/Keystore review and physical-device acceptance remain release gates. **Production deployment is not approved.**

## Validation

The exact-SHA Android workflow performs typecheck, unit tests, APK contract checks, KVM preflight, clean install and process-restart acceptance, then builds the separate normal-auth and empty-data preview APKs. See [Android acceptance and release gates](docs/ANDROID-ACCEPTANCE-AND-RELEASE-GATES.md) and [physical-device verification](docs/security/MYFIN-PHYSICAL-DEVICE-VERIFICATION.md).
