-- PostgreSQL persistence for the shared AR/AP party, document, allocation and audit contracts.
-- Additive migration. Apply after 003_accounting_uow_postgres.sql.
CREATE TABLE IF NOT EXISTS business_parties (
 party_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, legal_entity_id TEXT NOT NULL,
 branch_id TEXT, accounting_book_id TEXT NOT NULL,
 party_kind TEXT NOT NULL CHECK (party_kind IN ('customer','supplier','both')),
 display_name TEXT NOT NULL CHECK (length(btrim(display_name)) > 0),
 legal_name TEXT, tax_identifier TEXT, email TEXT, phone TEXT,
 status TEXT NOT NULL CHECK (status IN ('active','inactive')),
 created_at TEXT NOT NULL, created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS business_parties_scope_name
 ON business_parties(workspace_id,legal_entity_id,accounting_book_id,display_name);

CREATE TABLE IF NOT EXISTS receivables_documents (
 document_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, legal_entity_id TEXT NOT NULL,
 branch_id TEXT, accounting_book_id TEXT NOT NULL,
 document_kind TEXT NOT NULL CHECK (document_kind IN ('invoice','credit_note','receipt','supplier_bill')),
 party_id TEXT NOT NULL REFERENCES business_parties(party_id),
 document_number TEXT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('draft','pending_approval','issued','partially_settled','settled','voided')),
 issue_date TEXT NOT NULL CHECK (issue_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
 due_date TEXT NOT NULL CHECK (due_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND due_date >= issue_date),
 effective_date TEXT NOT NULL CHECK (effective_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
 recorded_at TEXT NOT NULL,
 calendar_system TEXT NOT NULL CHECK (calendar_system IN ('ETHIOPIAN','GREGORIAN')),
 calendar_algorithm_version TEXT NOT NULL,
 currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 currency_policy_version TEXT NOT NULL,
 currency_scale INTEGER NOT NULL CHECK (currency_scale BETWEEN 0 AND 6),
 total_minor TEXT NOT NULL CHECK (total_minor ~ '^[1-9][0-9]*$'),
 idempotency_key TEXT NOT NULL, created_by TEXT NOT NULL,
 receivable_account_id TEXT, payable_account_id TEXT,
 original_document_id TEXT REFERENCES receivables_documents(document_id),
 memo TEXT, created_at TEXT NOT NULL,
 UNIQUE(accounting_book_id,idempotency_key),
 UNIQUE(accounting_book_id,document_number),
 CHECK (document_kind <> 'credit_note' OR original_document_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS receivables_documents_party_status
 ON receivables_documents(accounting_book_id,party_id,status,due_date);
CREATE INDEX IF NOT EXISTS receivables_documents_original
 ON receivables_documents(original_document_id,document_kind,status,effective_date);

CREATE TABLE IF NOT EXISTS receivables_document_lines (
 line_id TEXT PRIMARY KEY,
 document_id TEXT NOT NULL REFERENCES receivables_documents(document_id) ON DELETE RESTRICT,
 original_line_id TEXT REFERENCES receivables_document_lines(line_id),
 description TEXT NOT NULL,
 net_minor TEXT NOT NULL CHECK (net_minor ~ '^[1-9][0-9]*$'),
 tax_minor TEXT CHECK (tax_minor IS NULL OR tax_minor ~ '^(0|[1-9][0-9]*)$'),
 currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 currency_policy_version TEXT NOT NULL,
 currency_scale INTEGER NOT NULL CHECK (currency_scale BETWEEN 0 AND 6),
 revenue_account_id TEXT NOT NULL,
 expense_account_id TEXT,
 tax_liability_account_id TEXT,
 CHECK ((tax_minor IS NULL AND tax_liability_account_id IS NULL) OR (tax_minor IS NOT NULL AND tax_liability_account_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS receivables_lines_document ON receivables_document_lines(document_id);
CREATE INDEX IF NOT EXISTS receivables_lines_original ON receivables_document_lines(original_line_id);

CREATE TABLE IF NOT EXISTS receivables_receipts (
 receipt_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, legal_entity_id TEXT NOT NULL,
 branch_id TEXT, accounting_book_id TEXT NOT NULL,
 party_id TEXT NOT NULL REFERENCES business_parties(party_id),
 document_number TEXT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('pending_approval','posted')),
 transaction_kind TEXT NOT NULL DEFAULT 'customer_receipt'
  CHECK (transaction_kind IN ('customer_receipt','supplier_payment')),
 currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 currency_policy_version TEXT NOT NULL,
 currency_scale INTEGER NOT NULL CHECK (currency_scale BETWEEN 0 AND 6),
 amount_minor TEXT NOT NULL CHECK (amount_minor ~ '^[1-9][0-9]*$'),
 cash_account_id TEXT NOT NULL,
 effective_date TEXT NOT NULL CHECK (effective_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
 recorded_at TEXT NOT NULL,
 calendar_system TEXT NOT NULL CHECK (calendar_system IN ('ETHIOPIAN','GREGORIAN')),
 calendar_algorithm_version TEXT NOT NULL,
 idempotency_key TEXT NOT NULL, created_by TEXT NOT NULL,
 UNIQUE(accounting_book_id,idempotency_key),
 UNIQUE(accounting_book_id,document_number)
);
CREATE INDEX IF NOT EXISTS receivables_receipts_scope_date
 ON receivables_receipts(accounting_book_id,effective_date,status);

CREATE TABLE IF NOT EXISTS receivables_payment_allocations (
 allocation_id TEXT PRIMARY KEY,
 receipt_id TEXT NOT NULL REFERENCES receivables_receipts(receipt_id) ON DELETE RESTRICT,
 invoice_id TEXT NOT NULL REFERENCES receivables_documents(document_id) ON DELETE RESTRICT,
 amount_minor TEXT NOT NULL CHECK (amount_minor ~ '^[1-9][0-9]*$'),
 status TEXT NOT NULL CHECK (status IN ('pending','posted','reversed')),
 idempotency_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS receivables_allocations_invoice
 ON receivables_payment_allocations(invoice_id,status);
CREATE INDEX IF NOT EXISTS receivables_allocations_receipt
 ON receivables_payment_allocations(receipt_id,status);

CREATE TABLE IF NOT EXISTS receivables_audit_events (
 event_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, legal_entity_id TEXT NOT NULL,
 branch_id TEXT, accounting_book_id TEXT NOT NULL,
 aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('party','document','receipt')),
 aggregate_id TEXT NOT NULL, event_type TEXT NOT NULL, actor_id TEXT NOT NULL,
 occurred_at TEXT NOT NULL, metadata_json TEXT NOT NULL,
 CHECK (jsonb_typeof(metadata_json::jsonb) = 'object')
);
CREATE INDEX IF NOT EXISTS receivables_audit_scope_time
 ON receivables_audit_events(workspace_id,legal_entity_id,accounting_book_id,occurred_at);
CREATE OR REPLACE FUNCTION receivables_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'receivables audit events are immutable'; END; $$;
DROP TRIGGER IF EXISTS receivables_audit_no_update ON receivables_audit_events;
CREATE TRIGGER receivables_audit_no_update BEFORE UPDATE OR DELETE ON receivables_audit_events
 FOR EACH ROW EXECUTE FUNCTION receivables_audit_immutable();
