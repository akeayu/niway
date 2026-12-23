# MYFIN A3 complete product contract

## Product identity and navigation

MYFIN is the personal/business finance product. The UI uses a dedicated MYFIN finance/security mark across the authentication shell, in-app header, splash, favicon and Android launcher. The visual system supports light and dark themes and responsive Android layouts.

Primary user-facing areas include Dashboard, Transactions, Accounts, Budgets, Savings Goals, Reports, Profile, Settings/Configuration, Subscriptions and About. The normal authentication package exposes Login, Registration and Account Recovery.

## Language and calendar

- Amharic is the default UI language; English is selectable.
- User language and appearance preferences persist in encrypted local settings.
- Transaction entry supports Ethiopian and Gregorian (G.C.) calendars.
- Ethiopian input is converted to a canonical Gregorian ISO date before ledger posting.
- Each journal entry retains the calendar system and algorithm version used for entry; display preference may change without rewriting historical dates.

## Finance entry and chart of accounts

Income and expense have independent category lists. Each list includes an in-app Add New modal; category values persist in encrypted settings. When the transaction posts, the category is resolved to a dedicated CoA account of the corresponding type.

The basic chart of accounts uses five classes and standard code ranges:
- Assets — 1xxx: cash, bank, receivables, inventory, equipment.
- Liabilities — 2xxx: payables and loans.
- Equity — 3xxx: owner capital and retained earnings.
- Income — 4xxx: sales, service and other income.
- Expenses — 5xxx: cost of sales, salaries, rent, utilities, transport and other expenses.

The CoA is initialized per workspace and missing standard codes are backfilled without deleting existing accounts. System account rows have zero opening balances; they are accounting structure, not sample transactions.

## Subscription modes

The catalogue exposes Free, Personal Pro, Business Pro, Enterprise and optional IROKA Intelligence. The comparison matrix is generated from the actual catalogue features and inheritance rules. Prices are not fabricated: where a plan has no verified price, the UI says so and checkout remains disabled.

## Local security and data separation

SQLCipher remains mandatory for local finance storage, with Android Keystore providing the encryption secret. No plaintext fallback is permitted.

Build profiles are isolated:
- Normal auth: `com.myfin.app`, database `myfin_finance_v2`.
- Empty-data UI preview: `com.myfin.app.preview`, database `myfin_finance_preview`, no synthetic transactions.
- CI acceptance: `com.myfin.app.acceptance`, database `myfin_finance_acceptance`, synthetic test fixtures only.

The legacy `myfin_finance` database is preserved but not loaded by the new normal app. Any user data in that legacy database requires explicit review before migration.

## Release boundary

The client UI and local finance workflow are not equivalent to a deployed production service. The current normal-auth CI build has an empty `VITE_MYFIN_API_BASE_URL`; email verification/recovery, live subscription billing, production signing, physical-device acceptance and independent security review remain open release gates.
