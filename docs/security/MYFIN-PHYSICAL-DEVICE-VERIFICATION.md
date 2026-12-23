# MYFIN physical-device verification

## Recommended build

Use the **empty-data UI preview APK** for layout review only. It uses application ID `com.myfin.app.preview` and encrypted database `myfin_finance_preview`; it bypasses the login gate and does not insert synthetic transactions. Do not use the preview package for real financial records. For v1.0 behavior verification, use a normal local-first APK built with the default startup mode (unset `VITE_MYFIN_LOCAL_FIRST` or set it to `1`) and native `MYFIN_LOCAL_FIRST=true`.

The preview creates the standard zero-balance chart of accounts (Assets, Liabilities, Equity, Income and Expenses) so the finance UI can be tested. These system accounts are expected and are not sample transactions. Do not enter real financial records into a debug preview build.

Use a separately built **remote-auth compatibility APK** only when inspecting the legacy Login, Registration and Account Recovery screens. That build must explicitly set `VITE_MYFIN_LOCAL_FIRST=0` and Gradle `-PmyfinLocalFirst=false`; live authentication additionally requires a configured API endpoint.

Do not install the **CI acceptance APK** (`com.myfin.app.acceptance`) for normal use. It intentionally contains synthetic acceptance transactions in its separate database.

## Data preservation

The old `myfin_finance` database from earlier candidate builds is not opened by the current normal app; the current normal app uses `myfin_finance_v2`. The old database is not deleted. Do not clear app storage or uninstall the old package until any data in that database has been reviewed and a migration/backup decision is made.

## Physical acceptance checklist

Record handset model, Android version, build SHA, APK SHA-256, date and test outcome.

- [ ] Install the UI preview APK and confirm the new MYFIN launcher icon.
- [ ] Confirm the branded splash screen and responsive layout.
- [ ] Open Dashboard, Transactions, Accounts, Budgets, Savings Goals, Reports, Profile, Settings, Subscriptions and About.
- [ ] Switch Amharic/English and confirm the selection persists after restart.
- [ ] Switch Ethiopian/G.C. calendar and verify transaction date entry and display.
- [ ] Switch Light/Dark appearance and confirm persistence.
- [ ] Record an income transaction; confirm only income categories appear and Add New opens the in-app modal.
- [ ] Record an expense transaction; confirm only expense categories appear and Add New opens the in-app modal.
- [ ] Confirm custom categories persist after process restart and map to income/expense CoA accounts after posting.
- [ ] Confirm the Accounts page groups Assets, Liabilities, Equity, Income and Expenses.
- [ ] Set a 6–12 digit local PIN from Settings while the owner vault is unlocked; confirm the passphrase remains available.
- [ ] Lock the vault; verify a wrong PIN is rejected and the correct PIN opens the same encrypted finance database.
- [ ] Enable biometric unlock; authenticate with the device's enrolled strong biometric and confirm the same database opens.
- [ ] Cancel biometric authentication and verify the vault remains locked; use PIN/passphrase fallback.
- [ ] Change or remove the enrolled biometric in Android settings; verify biometric unlock fails closed and passphrase/PIN recovery remains available.
- [ ] Confirm each quick action, navigation destination, account class and transaction type has its own abstract icon.
- [ ] Record real income/expense data and confirm the dashboard bar chart, category donut, income/expense pie and six-month trend update from ledger entries.
- [ ] Confirm charts show an honest empty state when no relevant ledger data exists; no synthetic values are shown.
- [ ] Switch Amharic/English and verify security controls, chart titles, labels and empty states follow the selected language.
- [ ] Force-stop and reopen; confirm encrypted local data is reopened and the owner gate returns locked.
- [ ] Capture screenshots and any errors.

## Current status

CI emulator acceptance does not replace this handset test. Physical-device validation remains **pending** until the handset model, Android version and actual results are recorded. Remote login, email recovery and subscription checkout are optional compatibility/online features and are not prerequisites for the local-first ledger.


## Side-by-side correction validation

The physical-device correction APK is built with application ID `com.myfin.app.devicefix`. Install it alongside the existing `com.myfin.app` application; do not uninstall, clear storage, or overwrite the existing installation. The validation package has a separate Android app sandbox, SQLCipher database and Keystore namespace, so it does not automatically contain the existing finance records. Use synthetic test records in this side-by-side build. A same-package update requires a stable signing certificate matching the installed APK and is not authorized by this validation workflow.
