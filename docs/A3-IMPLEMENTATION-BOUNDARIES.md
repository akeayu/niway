# A3 implementation boundaries

## Implemented in the current UI/accounting candidate

- Replaced the prior placeholder brand treatment with the MYFIN shield/finance mark in the in-app shell, auth screen, splash, favicon and generated Android launcher resources.
- Added a branded splash screen and responsive light/dark visual system.
- Added Amharic/English localization for primary navigation, authentication, profile, settings, security, finance, subscription catalogue and comparison content.
- Added persistent language, theme and calendar preferences.
- Added Ethiopian and Gregorian (G.C.) transaction-date entry. The ledger persists canonical Gregorian dates plus calendar provenance and algorithm version.
- Replaced the income/expense shared category list with separate lists. Each list includes an in-app “Add new” modal. Custom categories are saved in encrypted `app_settings`.
- Maps each income/expense category to a dedicated CoA account at posting time.
- Groups the CoA UI by Assets, Liabilities, Equity, Income and Expenses.
- Seeds the standard 18-account basic CoA per workspace and backfills missing account codes without deleting existing accounts.
- Displays the subscription catalogue and feature comparison without requiring an API response. Prices and checkout are deliberately not fabricated.
- Keeps login, registration, recovery and About screens in the normal-auth app path.

## Data and package isolation

| Build profile | Package ID | Database | Synthetic records |
|---|---|---|---|
| Normal auth | `com.myfin.app` | `myfin_finance_v2` | None |
| Empty-data UI preview | `com.myfin.app.preview` | `myfin_finance_preview` | None |
| CI acceptance | `com.myfin.app.acceptance` | `myfin_finance_acceptance` | CI-only fixtures |

The earlier acceptance APK reused the normal package/database identity and therefore exposed CI-generated transactions in the app the user inspected. That boundary has been corrected. The old `myfin_finance` database is not opened by the new normal app and is not deleted; any data in it must be reviewed before an intentional migration.

The empty-data preview creates only the default chart of accounts (zero balances) and the encrypted settings table. It does not seed sample transactions, budgets or savings goals.

## Preserved constraints

- SQLCipher remains mandatory for local finance storage.
- Android Keystore remains the encryption-secret provider.
- No plaintext database fallback was introduced.
- Ledger posting remains double-entry and immutable.
- Existing user accounts are preserved; standard account backfill is code-based and idempotent.
- Acceptance mode is not a production authentication path.

## Not release-approved

- Live API endpoint is absent from the current CI normal-auth build environment (`VITE_MYFIN_API_BASE_URL` is empty).
- Live email verification and account-recovery delivery are not proven.
- Subscription prices/payment provider/checkout are not configured.
- Production signing and release bundle generation are pending.
- Physical-device acceptance and independent key-loss/rotation/recovery review are pending.
- No merge or deployment has been performed.
