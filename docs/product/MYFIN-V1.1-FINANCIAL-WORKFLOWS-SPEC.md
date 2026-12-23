# MYFIN v1.1 — Financial Workflows Product Specification

**Product:** MYFIN local-first personal and business finance  
**Status:** Requirements/specification only; no feature in this document is represented as implemented.  
**Dependency:** Complete A3.5 P0 security, recovery and ledger correctness before enabling production financial workflows.

## 1. Product principles

- Local-first operation; core record creation and review work offline.
- Personal and each business remain separate accounting entities and encrypted data stores.
- Every posted financial effect is represented by balanced, immutable journal entries.
- Idempotency prevents duplicate posting from retries, repeated taps or schedule reprocessing.
- Reminders and schedule records are not proof of money movement.
- External payment execution requires explicit user consent, a supported licensed provider/bank integration, and independently verified settlement evidence.
- Never store payment credentials, PINs or provider secrets in plaintext or ordinary notification payloads.

## 2. Centralized notification center

### Functional scope
- Unified inbox across personal and business workspaces with entity-aware filtering.
- Categories: scheduled payment due/failed/completed, invoice issued/viewed/due/overdue/paid, budget threshold, savings goal, reconciliation exception, backup status and security event.
- Read/unread, mark all read, archive, category filters, date filters and notification preferences.
- Deep links to the relevant MYFIN screen after owner authentication.
- Offline local notifications; optional remote push only with explicit opt-in and a secure server integration.
- Quiet hours, per-category controls and privacy-preserving lock-screen previews.

### Data and correctness
- Durable event/outbox IDs, entity ID, event type, aggregate reference, created timestamp, delivery state, attempt count and idempotency key.
- Delivery attempts must be retryable without duplicating the underlying financial operation.
- Notification delivery is not a ledger posting.
- Sensitive amount, account and customer data should be hidden from lock-screen previews by default.

### Acceptance
- No cross-entity notification leakage.
- Exactly one logical notification per event/idempotency key.
- Offline events appear after app reopen and sync/delivery recovery.
- User preferences and read state persist across restart and backup/restore.

## 3. Ethiopian and Gregorian calendar integration

- Global E.C./G.C. preference plus per-schedule calendar basis.
- Calendar-aware date picker, monthly/yearly navigation, due dates and report periods.
- Canonical ledger effective date remains ISO Gregorian.
- Store calendar system, entered local date and algorithm/version where auditability requires it.
- Recurrence policies explicitly handle Pagume, leap years, month ends, time zone and daylight/UTC boundaries.
- Holiday/working-day support is a later adapter to an authoritative, versioned calendar data source.

## 4. Scheduled and recurring financial actions

### Supported record types
- One-time reminders and planned payments.
- Recurring income/expense templates.
- Future-dated internal transfers.
- Invoice due reminders and receivable/payable follow-ups.
- Salary, rent, loan installment, subscription and utility templates.

### State model

draft → awaiting_approval → scheduled → due → processing → completed

Terminal/exception states: cancelled, failed, reversed, skipped.

### Controls
- Frequency: once, daily, weekly, monthly, yearly and custom interval.
- Start/end date, calendar basis, amount/currency, source/target accounts, category, entity and memo.
- Optional approval threshold and owner confirmation.
- Retry policy with bounded attempts and explicit failure state.
- Duplicate prevention using a stable occurrence ID and idempotency key.
- Review and cancellation before execution.
- Missed-run policy after app downtime.

### Critical boundary

In the first release, MYFIN may create reminders and planned ledger workflows. It must not claim to autonomously move money. Actual bank/mobile-money transfers require a provider adapter, explicit authorization, secure credential/token handling, provider idempotency, transaction status verification, reconciliation and regulatory review.

## 5. Invoicing and billing

### Records
- Customer profile and billing contacts.
- Invoice header, unique entity-scoped number, issue date, due date, currency, line items, quantity, unit price, discounts, tax lines, notes and attachments.
- Status: draft, issued, partially_paid, paid, overdue, voided.
- Payment allocations and receipts.
- Credit notes and controlled correction history.

### Accounting behavior
- Draft invoices do not post to the ledger.
- Issuing an invoice posts receivable and revenue/tax accounts according to the approved accounting policy.
- Partial/full payment allocates against the receivable and posts balanced entries.
- Void/credit-note operations reverse or adjust through new journal entries; never edit posted history.
- Invoice totals, taxes, payment allocations, receivables and ledger balances must reconcile.
- Currency and tax treatment are explicit; no implicit FX conversion.

### Ethiopia-specific compliance boundary

Invoice numbering, VAT, withholding tax, required seller/buyer identifiers and statutory document formats must be configurable and reviewed against current authoritative Ethiopian requirements before any compliance claim. Do not hard-code rates or label the feature tax-compliant without validation.

## 6. Customer, supplier and settlement workflows

- Entity-scoped customer/supplier directory.
- Receivable/payable aging buckets and due-date reminders.
- Supplier bills and customer invoices.
- Allocation of receipts/payments to one or multiple open documents.
- Overpayment, partial payment, credit balance and reversal handling.
- Reconciliation dashboard for unmatched and partially matched payments.
- Attach supporting receipt/document files to the source transaction.

## 7. Reporting and export

### PDF
Invoices, receipts, account statements, transaction reports, balance sheet, income statement, cash-flow report, budget report and receivable/payable aging.

### CSV
Transactions, accounts, journal entries, customers, suppliers, invoice lines and schedule history.

### XLSX
Multi-sheet management reports with explicit currency columns, date range, entity, generation timestamp and formula-safe values.

### JSON
Versioned structured export for data portability and controlled migration.

### Security and integrity
- Export only the currently authorized entity/entities.
- Preview selected filters and record counts before export.
- Escape spreadsheet formula injection in CSV/XLSX.
- Include currency, timezone, date basis and export schema/version metadata.
- Encrypt backups separately; ordinary PDF/CSV exports are not backups.
- Never export keys, PIN verifiers, password hashes, recovery secrets or session tokens.
- Keep export audit events without recording sensitive document contents.

## 8. Dependencies and integration contracts

- Notification event/outbox service.
- E.C./G.C. date and recurrence engine.
- Schedule occurrence processor with idempotency.
- Invoice and customer/supplier domain services.
- Ledger posting and reversal APIs.
- Document generation and secure file access.
- Optional bank/mobile-money provider adapters, behind explicit capability flags.
- Entity-scoped authorization and audit trail.

## 9. Delivery sequence

1. Product/domain model review and acceptance scenarios.
2. Notifications and preferences (local-only).
3. Calendar-aware schedules and reminder engine.
4. Customer/supplier and invoice draft/issue/payment workflows.
5. PDF/CSV/XLSX/JSON exports.
6. Reconciliation, reporting and audit improvements.
7. Optional provider integration only after legal, security and provider review.

## 10. Acceptance gates

- [ ] Balanced journal entries for every posted invoice/payment/reversal.
- [ ] Duplicate event, schedule occurrence and payment submissions are idempotent.
- [ ] Personal/business entity isolation proven by automated tests.
- [ ] E.C./G.C. schedule boundaries tested across leap years and month ends.
- [ ] Notification privacy, delivery retries and offline persistence verified.
- [ ] Invoice totals, taxes, partial payments and receivables reconcile.
- [ ] PDF/CSV/XLSX/JSON exports are complete, scoped and safe.
- [ ] Accessibility and Amharic/English localization complete.
- [ ] No provider transfer is represented as completed without verified provider settlement evidence.