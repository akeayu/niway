# NIWAY M0 Codebase Audit and Shared Accounting Engine Contract

**Repository:** `akeayu/niway`  
**Branch:** `fix/niway-branding-device-ui`  
**Audited commit:** `320001404bfb20cad3bb82fc37747ace0532f7d1`  
**Audit mode:** read-only source/schema/test inspection. No migration execution, app-data access, database mutation, workflow dispatch, merge, release, or deployment.  
**Purpose:** establish the existing implementation baseline and the accounting contracts that all future NIWAY finance modules must use.

## 1. Executive findings

NIWAY already has a meaningful local accounting foundation. It is not necessary or desirable to introduce a second ledger. The current implementation includes:

- SQLite finance schema and checksum-tracked ordered migrations.
- Five-class chart of accounts, account hierarchy, workspace/entity isolation, and soft account deactivation.
- Integer-minor-unit money handling with JavaScript `bigint` in ledger types.
- Double-entry journal validation, content hashing, idempotent posting, immutable posted entries, and reversal entries.
- Local encrypted SQLite through Capacitor SQLCipher and Android Keystore-backed per-database secrets.
- Durable finance command receipts and a generic retryable sync outbox.
- Local business-vault registry and separate encrypted business databases.
- Basic budget/savings services, strategic calendar/date conversion, reports/export builders, and a broad Vitest suite.

The main architectural weakness is not the absence of a ledger. It is that the current ledger is still a **small local cash-transaction ledger**, while the product direction requires a multi-book, multi-currency, dimension-aware accounting platform with governed posting, subledgers, close management, and controlled integrations.

**Recommendation:** retain the existing journal tables and posting invariants as the compatibility baseline. Evolve them additively behind a single Accounting Engine contract. Do not let invoices, budgets, inventory, projects, or future connectors write directly to ledger tables.

## 2. Repository and application inventory

### 2.1 Build and runtime

| Area | Observed implementation |
|---|---|
| Language/runtime | TypeScript, Node.js 22+ toolchain |
| Build | Vite 6; Capacitor 8 Android shell |
| Tests | Vitest 3; `npm run typecheck`, `npm test`, `npm run check` |
| Local persistence | `@capacitor-community/sqlite` 8.1.1; SQLCipher encryption required for encrypted stores |
| API runtime | Node.js + PostgreSQL in `backend/`; currently identity, organizations and subscriptions, not the authoritative financial ledger |
| Android | Native Java plugins for Keystore, migration, owner/session vault and report export |
| Export | CSV/XLSX/PDF builders and print path |
| External payment | No configured payment provider; checkout intentionally disabled |
| Financial sync | Backend README explicitly says cross-device financial sync/server-side finance services are not yet enabled |

### 2.2 Main source map

| Path | Responsibility | M0 observation |
|---|---|---|
| `app/index.html` | Main application markup | Approximately 79 KB; one large multi-section document with dashboard, transactions, accounts, budgets, reports, strategy, settings, profile and business registration surfaces |
| `app/main.ts` | UI state, event handlers, rendering and service orchestration | Approximately 196 KB; application UI/controller logic remains concentrated in one large module |
| `src/domain/money.ts` | Currency and money primitives | BigInt minor units; currency code validation; configurable scale 0–6; decimal parser |
| `src/ledger/ledger.ts` | Journal types and invariants | Journal lines, journal entry, posted-entry, balance validation and exact reversal validation |
| `src/ledger/posting-service.ts` | Posting orchestration | SHA-256 canonical content hash, idempotency check, entity/account validation, atomic repository transaction |
| `src/storage/sqlite.ts` | Node SQLite repository and migrations | Serialized `BEGIN IMMEDIATE`, immutable migration checksums, posted journal persistence |
| `src/storage/capacitor.ts` | Capacitor SQLite adapter | Per-database encrypted connection, Keystore secret verification, parameterized access and transactions |
| `src/finance/finance-service.ts` | Current finance application service | Personal/business charts, transaction commands, income/expense/transfer journals, balances, summaries and reversal |
| `src/finance/budget-service.ts` | Budget and savings | Simple amount/category/date budgets and manually accumulated savings goals |
| `src/finance/business-vault.ts` | Local business isolation | Business registry, separate encrypted DB, provisioning recovery and business open/close |
| `src/calendar/ethiopian.ts`, `ethiopian-locale.ts` | Calendar conversion and localization | E.C./G.C. conversion and labels |
| `src/calendar/strategic-calendar.ts` | Strategy periods | Daily/weekly/monthly/quarterly/annual period calculation and five-year calendar; not a persisted plan/event domain |
| `src/reports/reporting-periods.ts`, `export-builders.ts` | Reporting and exports | Period/range and report/export helpers |
| `src/offline/outbox.ts`, `sqlite-outbox.ts`, `capacitor-outbox.ts` | Offline commands and sync retries | Durable outbox, leases, retry and acknowledgement primitives |
| `src/platform/*`, `src/server.ts`, `backend/*` | API and identity/org platform | PostgreSQL-backed identity/org/subscription runtime; not financial-system-of-record today |

### 2.3 Existing user-facing page map

The current HTML contains these principal page/section IDs:

- Dashboard, transactions, transaction detail.
- Accounts, account detail and account editor.
- Budgets and savings goals.
- Reports, financial charts and export actions.
- Strategy plan form, strategic calendar timeline, strategic actual and daily-practice forms.
- Settings, profile and subscription/about surfaces.
- Local business registration, business selector and organization membership/invitation surfaces.
- Shared transaction/account/category/entity modals.

There is **no dedicated invoice lifecycle page, dedicated calendar event workspace, dedicated KPI catalog/performance monitor, dedicated financial close workspace, inventory module, AP/AP subledger workflow, or enterprise consolidation module** in the audited page inventory. A strategy period calculator and five-year timeline are present, but this is not equivalent to persisted plan versions, milestones, approvals, event links and performance history.

The UI is still a large single HTML/TypeScript surface. Modular page/component extraction should follow the domain contracts; it must not create new parallel business logic in UI handlers.

## 3. Existing database inventory

The checked-in local finance migrations at the audited SHA are:

| Migration | Schema responsibility |
|---|---|
| `001_finance_and_outbox.sql` | Entities, accounts, journal entries/lines, immutable-posted triggers, reversal reference, sync outbox |
| `002_outbox_leases.sql` | Outbox lease expiry and last error |
| `003_finance_command_receipts.sql` | Durable finance command receipt, payload hash, pending/posted/rejected state |
| `004_account_lifecycle.sql` | Immutable account identity and no-delete/soft-deactivation rule |
| `005_budgets_goals_settings.sql` | Budgets, savings goals, app settings |
| `006_business_vault_registry.sql` | Local business vault metadata |
| `007_chart_of_accounts_hierarchy.sql` | Account parent hierarchy, normal balance, posting/group flag and hierarchy guards |

Key existing table semantics:

- `entities`: current ledger/workspace boundary with display name and base currency.
- `accounts`: entity-scoped account, unique entity/code, one currency per account, five account classes, active state.
- `journal_entries`: entity-scoped idempotency key, effective date, recorded timestamp, E.C./G.C. provenance, source reference, draft/posted status, posted timestamp, SHA-256 content hash, reversal target.
- `journal_lines`: account/entity/currency, integer debit and credit minor units, exactly one positive side per line.
- `finance_commands`: durable transaction command intent, payload hash, pending/posted/rejected receipt and journal reference.
- `sync_outbox`: generic command envelope, idempotency, aggregate version, status, retry count, lease and receipt.
- `budgets`: one amount/category/currency/date-range record; no allocation rows, dimension/plan links or budget-vs-ledger actual table.
- `savings_goals`: target and saved amount; contributions are not ledger journal references.
- `business_vault_registry`: owner-bound local business registry and encrypted database identity.
- `app_settings`: local key/value preferences and some UI-level persisted configuration.

The separate PostgreSQL backend migrations serve identity, organizations, invitations and subscriptions. The backend README states that financial records remain in Android SQLCipher and that cross-device finance sync/server-side finance services are not yet enabled.

## 4. Existing accounting invariants and test coverage

### 4.1 Confirmed invariants

1. A journal must have at least two lines.
2. Every line has exactly one positive debit or credit.
3. Journal totals balance independently for each currency in the current single-currency-per-account model.
4. Account IDs must be active, in the same entity and in the expected currency for ordinary posting.
5. A posted journal is immutable and cannot be deleted; correction is a separate reversal journal.
6. Reversal must exactly invert the original account/currency debit and credit amounts and can occur once per original.
7. Journal posting uses a canonical SHA-256 content hash and idempotency key; reuse of a key with a different payload is rejected.
8. SQLite posting uses a transaction; the Node SQLite repository serializes calls sharing one connection.
9. Migration application is ordered, transactional and checksum-verified; a changed historical migration fails closed.
10. Money arithmetic uses `bigint` minor units; SQLite values are range-checked against signed 64-bit integer limits.
11. The Android SQLite adapter requires encryption for encrypted databases and checks the actual database key with the Keystore-backed provider.
12. Business vault setup is resumable and does not delete an incomplete registration on failure.

### 4.2 Existing test suites found

- `tests/sqlite-ledger-integrity.test.ts`
- `tests/sqlite-persistence.test.ts`
- `tests/finance-service.test.ts`
- `tests/capacitor-adapter.test.ts`
- `tests/capacitor-sqlite-import-patch.test.ts`
- `tests/capacitor-sqlite-per-database-patch.test.ts`
- `tests/niway-migration.test.ts`
- `tests/niway-migration-acceptance-fixtures.test.ts`
- `tests/ethiopian-locale-reporting.test.ts`
- `tests/strategic-calendar.test.ts`
- `tests/strategic-calendar-ui-contract.test.ts`
- `tests/report-export-builders.test.ts`
- `tests/amharic-localization-coverage.test.ts`
- Identity, organization, HTTP API, platform, owner-vault and Android security/acceptance suites.

The finance tests cover personal/business chart isolation, account hierarchy, balances, income/expense/transfer journals, reversal, durable command replay, payload mismatch rejection, migration and persistence recovery. The calendar tests cover E.C./G.C. period boundaries and five-year period calculation. These tests are useful foundations, but do not establish enterprise accounting or a full close/approval system.

**No full test command was run as part of this read-only source audit.** The inventory records test files and source contracts, not a new passing test result.

## 5. M0 findings: gaps and risks to resolve before feature work

### 5.1 Critical accounting contract gaps

| Gap | Current evidence | Required design response |
|---|---|---|
| Legal entity vs workspace vs accounting book are conflated | `entity_id` is used as the ledger scope and local business-vault entity | Introduce explicit workspace, legal entity, branch and accounting book identities; preserve current entity IDs as a legacy mapping during transition |
| Multi-currency is incomplete | Account and journal line each have one currency; journal balances per currency; base currency is stored on entity but no exchange-rate snapshot or functional-currency line amount exists | Add transaction/functional/reporting currency, rate snapshot and functional-currency balancing contract |
| Currency scale is not persisted | Money primitive accepts scale 0–6, while account/journal schema stores currency only and finance parsing defaults to scale 2 | Add currency metadata/precision policy and persist scale/rounding policy used at posting |
| No accounting periods or close lock | No fiscal calendar, open/closed period table or period lock in migrations | Add fiscal calendars, period status, lock version, close checklist and controlled reopen policy |
| No approval lifecycle | Journal status is draft/posted; finance command status is pending/posted/rejected | Add explicit maker-checker approval state machine and segregation-of-duties enforcement before posting |
| No accounting dimensions | No normalized cost center, department, project, location, fund or intercompany dimensions on journal lines | Add governed dimension definitions and line assignments; preserve reportable dimensional history |
| No first-class source documents | Source is a free-form string; no document/attachment entity or typed posting provenance | Add source document, source module, source record, attachment/evidence references and posting adapter contract |
| No AR/AP subledgers | No customer/vendor balances, invoice/bill/receipt/payment allocation schema | Add AR/AP subledger contracts that reconcile exactly to control accounts |
| No inventory subledger | Inventory accounts exist in business CoA but no stock item/movement/valuation tables | Add inventory movement and valuation ledger; never mutate GL directly from UI |
| No fixed-asset/revenue schedules | No asset register, depreciation book or revenue schedule tables | Add source subledgers and posting policies |
| No multi-book accounting | No statutory/management/tax book or book-specific journal identity | Add accounting books and book-scoped posting/idempotency |
| No intercompany/consolidation | No intercompany trading partner, elimination journal or consolidation run | Add later enterprise layer after single-entity books are correct |
| Outbox is not proven atomic with ledger posting | Generic outbox and ledger repository both exist; finance command posting and receipt update use separate transaction boundaries | Define a single repository unit of work that commits journal, command receipt and outbox event atomically |
| Budget is not ledger-derived | Budget stores one amount/category/date range; no allocations/actuals table; savings contributions update a scalar | Add budget lines/allocations and derive actuals from posted journal lines with versioned mapping rules |

### 5.2 Query and service correctness review items

- **Balance query posting filter:** `listAccountBalances` and `getFinancialSummary` aggregate `journal_lines` without explicitly joining `journal_entries` on `status='posted'`. Normal transaction posting currently inserts draft and posts within one transaction, but any future persisted-draft or staged-posting workflow could cause draft lines to leak into balances. Add a regression test and require all financial actual/balance queries to filter posted entries explicitly.
- **Finance command lifecycle:** `recordTransaction` persists a pending command, posts the journal in a separate repository transaction, then updates the command receipt in another transaction. Replay/recovery is deliberately idempotent and repairs a crash between posting and receipt update; however, a future sync event must not be emitted separately from the posting commit. The Accounting Engine should make command receipt, posted journal and outbox insertion one atomic unit where the storage adapter supports it.
- **Category-account creation:** transaction categorization can create/find a CoA counterpart account. This behavior should be a posting policy/service operation, not a UI concern, and must remain race-safe under concurrent command submission.
- **Reversal adapter scope:** current `reverseTransaction` recognizes app-specific source-reference metadata. The generalized engine needs typed reversal policies for all source modules, while preserving existing historical source references.
- **Entity lifecycle and base currency:** changing an entity's base currency after transactions exist needs a controlled policy; it must not reinterpret existing posted values.
- **Budget contributions:** savings goal contributions are not linked to cash accounts or posted journals. Until that is implemented, the saved amount is a goal-progress value, not an accounting balance.
- **Date/time provenance:** effective dates are canonical Gregorian ISO dates and calendar system/algorithm are retained. Extend this to fiscal calendar and accounting-period resolution; do not use a display calendar as the stored ledger date.

### 5.3 UI/domain separation

The current app shell has a broad page ID map, but state, DOM rendering, persistence and service calls are heavily concentrated in `app/main.ts`. Future modularization should introduce route/view modules and application use cases that depend on domain service contracts. UI components must not execute SQL or construct journal lines directly.

## 6. Shared NIWAY Accounting Engine — target architecture

### 6.1 Layer boundaries

```text
NIWAY UI / Android / Web
        |
Feature modules and application use cases
(Sales, Purchases, Expenses, Banking, Inventory, Projects, Assets, Payroll*)
        |
Domain services and subledgers
(AR, AP, Inventory, Fixed Assets, Tax, Projects, Budget, Close)
        |
Accounting Engine API
  - Command validation and idempotency
  - Approval and posting policy
  - Period and book validation
  - Journal construction and posting
  - Reversal/correction
  - Audit and outbox event
        |
Ledger Repository / Unit of Work
        |
SQLite + SQLCipher (offline authority) ---- optional sync adapter ---- PostgreSQL
        |
Reporting projections and reconciliation services

*Payroll and tax behavior remains jurisdiction-gated and is not enabled without validated rules.
```

### 6.2 Ownership rules

- The Accounting Engine is the only component allowed to create or post general-ledger journals.
- Subledgers own their operational documents and lifecycle (invoice, bill, stock movement, asset event, payment allocation); they request accounting through typed posting commands.
- Budget, KPI, dashboards and reports are read models/projections. They never post accounting entries.
- External connectors import into staging, validate and reconcile, then submit typed commands. They cannot write directly to journal tables.
- UI modules invoke application use cases; they do not access SQL or ledger repository methods.
- A posted journal is append-only. Corrections use an auditable reversal and, where needed, a replacement entry.
- External services are optional adapters. Offline local accounting must not depend on a live provider.

## 7. Canonical accounting contracts

These are target domain contracts, not claims that the schema or code already implements them. Implement them in small increments with compatibility adapters.

### 7.1 Identity and book scope

- `WorkspaceId`: owner/team/business collaboration boundary.
- `LegalEntityId`: registered accounting entity with country, legal identity and functional currency.
- `BranchId`: operational branch/location within a legal entity.
- `AccountingBookId`: ledger book with book type (statutory, management, tax where legally supported), accounting basis, currency policy and fiscal calendar.
- `EntityId`: retain as legacy storage identity and map to exactly one workspace/legal entity/book during migration; do not repurpose existing IDs silently.

Every journal command and posted journal must be scoped to one accounting book and legal entity. A workspace may contain multiple legal entities and books, subject to permissions.

### 7.2 Money and currency

- Money is an integer minor-unit amount plus ISO currency code and explicit currency scale.
- No binary floating-point in money, rates, tax amounts or posted totals.
- Store the exact exchange-rate numerator/denominator or deterministic decimal representation, rate source, timestamp, direction and rate ID used by a posting.
- Preserve transaction currency amount, functional currency amount and optional reporting currency conversion separately.
- Functional-currency debit total must equal functional-currency credit total for each posted journal/book.
- Define rounding mode and residual handling per book; rounding adjustments must be explicit posted lines, never hidden arithmetic.
- Currency metadata must be versioned so later currency precision changes do not reinterpret historical amounts.

### 7.3 Journal command and state machine

Target command envelope:

```ts
type JournalCommand = {
  commandId: string;
  idempotencyKey: string;
  workspaceId: string;
  legalEntityId: string;
  accountingBookId: string;
  effectiveDate: string;       // canonical Gregorian YYYY-MM-DD
  calendarInput: { system: "ETHIOPIAN" | "GREGORIAN"; algorithmVersion: string };
  source: { module: string; recordType: string; recordId: string; documentId?: string };
  actorId: string;
  payloadHash: string;
  lines: JournalCommandLine[];
};

type JournalCommandLine = {
  accountId: string;
  transactionCurrency: string;
  transactionDebitMinor: string;
  transactionCreditMinor: string;
  functionalDebitMinor: string;
  functionalCreditMinor: string;
  exchangeRateId?: string;
  dimensions: Record<string, string>;
  memo?: string;
};
```

Persisted lifecycle:

```text
draft -> pending_approval -> approved -> posted
                    |             |
                    +-> rejected  +-> rejected before posting only

draft -> void
posted -> reversed (by a new linked reversal journal; never mutate original)
```

- A draft is editable and has no ledger effect.
- Pending approval is immutable to its preparer except through an explicit return-for-edit workflow.
- Maker and checker must be different identities for configured sensitive actions.
- A posted record is immutable; there is no direct posted-to-void transition.
- Period lock, permissions, account posting eligibility, currency/rate, balance and source ownership are checked again at final post, not only at draft creation.

### 7.4 Idempotency, concurrency and atomicity

- Unique key scope: `(accounting_book_id, idempotency_key)`; command ID is also unique.
- Store a canonical payload hash. Same key + same hash returns the original result; same key + different hash is a hard conflict.
- A transaction is one atomic unit: reserve/claim command, validate current state, insert journal header/lines, post state, write audit event, update command receipt, and insert outbox event.
- Use database uniqueness constraints as the final race arbiter. Application-level pre-checks alone are insufficient.
- Use a serializable transaction or an equivalent SQLite `BEGIN IMMEDIATE` unit of work. Avoid nested transactions across service layers.
- Outbox delivery is at-least-once; consumers must be idempotent. Acknowledgement never changes the original journal.
- Retry after process death must return the exact original posted journal, not create a second journal.
- Reversal is a new idempotent command and can only reference an eligible posted original in the same book/entity.

### 7.5 Journal and line invariants

- Minimum two lines; each line has exactly one positive debit or credit.
- Each line account belongs to the same legal entity/book and is active, postable and valid on the effective date.
- No posting to grouping/header accounts.
- Sum functional debits = sum functional credits per journal/book.
- Enforce account and period rules in both application service and database constraints/triggers where possible.
- Posted journal headers and lines are immutable and undeletable.
- Store created/approved/posted actor and timestamps, policy/version references, source document and hash.
- Account hierarchy cannot contain cycles; parent and child must share legal entity, book, currency policy and account class as appropriate.

### 7.6 Periods, dimensions and approvals

- Fiscal calendar has versioned fiscal years and periods; period status is open, soft-close, closed or locked.
- Posting is rejected in a closed/locked period unless a separately authorized reopen or adjustment-period policy permits it.
- Dimensions are typed and governed (department, cost center, project, location, fund, intercompany partner); journal line dimension assignments are normalized and validated against effective dates.
- Approval policies are configurable by action, amount threshold, account, entity, dimension and risk. A user cannot approve their own restricted action.
- Every approval/rejection/reopen/override creates an immutable audit event with actor, reason and before/after state.

### 7.7 Subledger integration contract

Each feature module implements a typed posting adapter. The adapter does not write journal tables.

Examples:

- Sales invoice issue/settlement/credit note -> AR subledger -> revenue, receivable, tax and cash journals.
- Supplier bill/payment/vendor credit -> AP subledger -> expense/asset, payable, tax and cash journals.
- Inventory receipt/issue/transfer/adjustment -> inventory subledger -> stock, clearing, COGS and variance journals.
- Fixed asset acquisition/depreciation/disposal -> asset subledger -> asset, accumulated depreciation, expense and gain/loss journals.
- Project time/expense/billing -> project cost ledger and AR -> approved cost/revenue journals.
- Bank statement import/reconciliation -> cash subledger -> matched/unmatched exceptions and controlled adjustment journals.
- Budget and KPI modules read posted journals and operational facts; they do not create journal lines.

Each subledger must reconcile its control-account balance to the general ledger by book, entity, currency and period. Differences create visible exceptions; they must not be silently plugged.

## 8. Target domain model and table families

Implement only when the relevant module is scheduled. Names are logical targets; exact physical names can follow existing naming conventions.

| Domain | Target records |
|---|---|
| Identity/accounting scope | workspaces, legal_entities, branches, accounting_books, entity_book_mappings |
| Currency/FX | currencies, currency_policies, exchange_rates, exchange_rate_sources |
| General ledger | accounts (evolve), journal_entries (evolve), journal_lines (evolve), journal_dimensions, posting_commands, audit_events |
| Period control | fiscal_calendars, fiscal_years, accounting_periods, period_close_runs, period_locks |
| Approvals | approval_policies, approval_requests, approval_steps, approval_decisions |
| Documents | source_documents, document_attachments, document_extractions, posting_source_links |
| AR | customers, sales_quotes, sales_orders, invoices, invoice_lines, credit_notes, receivables, receipt_allocations |
| AP | vendors, purchase_requests, purchase_orders, supplier_bills, vendor_credits, payment_allocations |
| Banking | cash_accounts, bank_statement_imports, bank_statement_lines, reconciliation_sessions, reconciliation_matches |
| Inventory | items, units_of_measure, warehouses, stock_movements, inventory_valuations, stock_reservations |
| Projects | projects, project_tasks, time_entries, project_costs, project_budgets |
| Fixed assets | fixed_assets, depreciation_books, depreciation_runs, asset_disposals |
| Planning/budget | plans, plan_periods, objectives, milestones, budget_versions, budget_allocations, budget_actual_projections, scenarios |
| KPI/reporting | kpi_definitions, kpi_observations, report_definitions, report_runs, reporting_projections |
| Close/assurance | close_templates, close_tasks, account_reconciliations, reconciliation_items, evidence_links, reviewer_signoffs |
| Integration | connector_accounts, connector_capabilities, external_id_mappings, import_batches, import_rows, sync_conflicts, outbox_events |

Do not add all these tables in one migration. Build only the minimum schema required by each accepted vertical slice, with migration fixtures and compatibility tests.

## 9. Compatibility and migration policy

1. Preserve all existing entity, account, journal, line, command, outbox, budget, savings and business-vault records.
2. Never rewrite historical posted journal content or historical migration files.
3. Add a mapping layer from legacy `entity_id` to new workspace/legal entity/book scope.
4. Backfill legacy journal lines with a documented default book and functional currency only when the mapping is verified. If a rate or currency interpretation is unknown, mark the record for review; never invent an exchange rate.
5. Keep existing idempotency keys and content hashes valid. New hash canonicalization must be versioned; do not recalculate old hashes under a new serializer.
6. Preserve the encrypted database name, SQLCipher key material, Keystore bindings and backup compatibility.
7. Use additive migrations, schema-version fixtures and upgrade tests from every supported prior schema. No destructive reset.
8. Do not run migrations against a user's production or personal database during development. CI uses synthetic fixtures.

## 10. M0 completion checklist and next implementation gates

### M0 — Inventory
- [x] Repository tree and source/module map inspected.
- [x] Main UI sections and current page inventory inspected.
- [x] Local migration set and key table semantics inspected.
- [x] Ledger types, posting service, SQLite repositories and money primitive inspected.
- [x] Finance, budget and business-vault service boundaries inspected.
- [x] Existing finance, persistence, calendar, localization and report test suites identified.
- [x] API boundary and current lack of server-side finance sync recorded.
- [x] Critical design gaps and correctness review items documented.
- [ ] Run a clean, exact-SHA baseline `npm run check` and existing Android acceptance only after workflow queue inventory and one-at-a-time execution; this is not required to complete the read-only source inventory.

### M1 — Accounting contract implementation preparation
- [x] Add typed interfaces for accounting scope, currency policies/amounts, FX snapshots, journal command, posting result, command receipt, approval policy/decision, posted journal, audit event and outbox event.
- [x] Specify the shared atomic repository unit-of-work API for Node SQLite and Capacitor SQLite; concrete adapters remain a later acceptance gate.
- [x] Add regression test proving account balances and financial summaries exclude non-posted entries.
- [ ] Add concurrency/idempotency tests for same key/same payload, same key/different payload, simultaneous same-key submissions, process interruption and outbox atomicity.
- [x] Define a typed, explicitly verified legacy entity-to-book mapping contract; schema-upgrade fixtures remain required before any migration.

### M2 — Core accounting engine vertical slice
- [ ] Implement typed command validation and one posting orchestrator over the existing journal repository.
- [ ] Integrate command receipt + journal + audit + outbox atomically.
- [ ] Add currency precision metadata and functional-currency balance contract.
- [ ] Add fiscal-period posting guard and minimal approval policy.
- [ ] Prove local offline posting, process-restart replay, reversal and migration compatibility.

### M3+ — Subledgers and enterprise capability
Only after M2 passes should NIWAY add AR/AP, invoice lifecycle, bank reconciliation, inventory, projects, fixed assets, financial close, multi-entity consolidation and provider connectors.

## 11. Safety and release boundary

- This audit and contract are documentation-only.
- No source code or SQL migration was changed by the audit.
- No workflow was dispatched by this audit.
- No local device data, personal/business vault, SQLCipher key, production database, or server deployment was accessed or modified.
- The audited branch remains a feature branch; merge, release and deployment remain separate explicit decisions.
