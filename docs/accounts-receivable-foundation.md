# Shared party, document and AR foundation

This increment introduces one scoped customer/supplier party identity and reusable document primitives, then implements AR invoices, credit notes, customer receipts and allocations. AP is intentionally deferred and must reuse these contracts and the same posting boundary.

- Parties are customer, supplier or both; AR/AP do not maintain separate party masters.
- All records carry workspace, legal entity, optional branch and accounting book scope.
- Monetary values are integer minor units with an explicit currency-policy version and scale.
- Fiscal effective dates are Gregorian ISO dates. Ethiopian/Gregorian display calendar and algorithm version are retained separately.
- Tax is explicit only: a tax amount requires a tax-liability account; no tax rate or tax amount is inferred.
- Draft documents never post. Issued documents are corrected through credit notes; only drafts can be voided.
- Invoice, credit-note and receipt effects are AccountingJournalCommand objects submitted through the canonical posting path.
- A repository adapter must execute document, allocation, audit, outbox and canonical posting work in one underlying transaction. It must delegate to postAccountingJournalCommand; direct journal writes and nested transactions are forbidden.
- Pending allocations do not settle invoices. Only posted allocations reduce balances.
- Cross-currency AR is disabled until persisted FX snapshots and explicit functional-currency amounts are supplied.
- Unapplied receipts are rejected in this first increment; they require a separately configured customer-advance liability account.
- AP supplier bills will reuse BusinessParty, date/currency/document contracts, approval and allocation foundations, with AP-specific posting directions/account mappings only.
