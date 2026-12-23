# A3 UI, calendar and accounting implementation

## Brand and UI

The old placeholder mark is replaced by the MYFIN shield/finance identity in the app header, auth screen, branded web splash, favicon and generated Android launcher icon. The app defaults to a light theme and supports dark mode. Amharic is the default language, with English available in settings. Primary UI labels and dynamic subscription/finance content are localized.

## Authentication and product information

The normal-auth build retains Login, Registration and Account Recovery screens. About, Settings/Configuration, Security and Subscriptions are available in the application shell. The subscription page renders the local catalogue and a feature comparison for Free, Personal Pro, Business Pro, Enterprise and optional IROKA Intelligence. Missing prices are shown as not configured; checkout is not enabled without verified billing.

## Ethiopian and Gregorian calendars

The transaction form exposes Ethiopian and Gregorian (G.C.) selectors. A date entered in the Ethiopian calendar is converted to canonical Gregorian ISO form before it reaches the ledger. Each journal entry stores the chosen calendar system and algorithm version. The global display calendar preference is persisted in encrypted settings and can be changed without rewriting the stored effective date.

## Transaction categories

Income and expense use different category lists. Each list has an Add New item that opens an in-app modal rather than a browser prompt. Custom category lists are persisted in `app_settings` inside the SQLCipher database.

When a transaction posts, its category is resolved to an account with the matching income/expense class. New category accounts receive a code in the corresponding 4xxx or 5xxx class. Repeated use of the same category reuses the same active account.

## Basic chart of accounts

The application seeds the standard five accounting classes:
- Assets (1xxx): cash, bank, accounts receivable, inventory, equipment.
- Liabilities (2xxx): accounts payable, loans payable.
- Equity (3xxx): owner capital, retained earnings.
- Income (4xxx): sales, service, other income.
- Expenses (5xxx): cost of sales, salaries, rent, utilities, transport, other expenses.

Seeding is idempotent and backfills missing account codes without deleting user-created accounts. The account page groups the list by class. Default accounts have zero balances and are system accounting structure, not sample financial activity.

## Database isolation and test-data explanation

The earlier acceptance APK used the normal package/database identity and deliberately wrote three synthetic transactions for first-install and process-restart testing. That was a packaging boundary error and explains the records visible in that build.

The current profiles are isolated:
- Normal app: `com.myfin.app`, database `myfin_finance_v2`.
- Empty-data preview: `com.myfin.app.preview`, database `myfin_finance_preview`.
- CI acceptance: `com.myfin.app.acceptance`, database `myfin_finance_acceptance`.

The preview has no synthetic transactions. The legacy `myfin_finance` database is left untouched and is not loaded by the current normal app. It must be reviewed before any deliberate data migration or deletion.

## Deployment status

The normal-auth APK build currently receives an empty `VITE_MYFIN_API_BASE_URL`. This is a hard blocker for live login, registration, email verification and recovery. The catalogue has no verified prices, so billing/checkout is not live. The generated APKs are debug builds. Production signing, physical-device validation and independent SQLCipher/Keystore review remain outstanding.
