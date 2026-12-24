# Guarded accounting command posting

The canonical command entrypoint is `postAccountingJournalCommand` in `src/accounting/posting-service.ts`.

It validates the immutable journal command and executes fiscal-period, currency-policy, FX-snapshot and approval-policy checks inside the `AccountingRepository.transaction` callback. Missing or non-open fiscal periods, missing policies, invalid currency policy references, missing FX snapshots and rejected commands fail closed.

A command awaiting maker-checker approval is persisted as `pending_approval`, with an audit event and outbox event in the same transaction. Replaying the same command after a distinct checker approval may post it. A successful post writes the posted journal, transitions the optimistic command receipt to `posted`, appends the audit event and enqueues the outbox event atomically. Replays of a posted command return `duplicate` without creating additional journal, audit or outbox rows.

Both Node SQLite and Capacitor SQLite repositories provide the transaction boundary. This module is the canonical accounting command API; legacy `FinanceService.recordTransaction` remains a separate compatibility path and must not be represented as having canonical fiscal-period or approval enforcement until it is migrated to this command contract.

The migration is additive. Production migrations, merges, releases, deployment and device installation remain separate acceptance decisions.
