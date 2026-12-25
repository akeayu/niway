-- Shared party/document foundation for AR now and AP reuse later. Additive only.
CREATE TABLE business_parties (
 party_id TEXT PRIMARY KEY NOT NULL,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 party_kind TEXT NOT NULL CHECK(party_kind IN ('customer','supplier','both')),display_name TEXT NOT NULL CHECK(length(trim(display_name))>0),
 legal_name TEXT,tax_identifier TEXT,email TEXT,phone TEXT,status TEXT NOT NULL CHECK(status IN ('active','inactive')),created_at TEXT NOT NULL,created_by TEXT NOT NULL
);
CREATE INDEX business_parties_scope_name ON business_parties(workspace_id,legal_entity_id,accounting_book_id,display_name);
CREATE TABLE receivables_documents (
 document_id TEXT PRIMARY KEY NOT NULL,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 document_kind TEXT NOT NULL CHECK(document_kind IN ('invoice','credit_note','receipt','supplier_bill')),party_id TEXT NOT NULL REFERENCES business_parties(party_id),
 document_number TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('draft','pending_approval','issued','partially_settled','settled','voided')),
 issue_date TEXT NOT NULL CHECK(length(issue_date)=10),due_date TEXT NOT NULL CHECK(length(due_date)=10 AND due_date>=issue_date),
 effective_date TEXT NOT NULL CHECK(length(effective_date)=10),recorded_at TEXT NOT NULL,
 calendar_system TEXT NOT NULL CHECK(calendar_system IN ('ETHIOPIAN','GREGORIAN')),calendar_algorithm_version TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(length(currency)=3 AND currency=upper(currency)),currency_policy_version TEXT NOT NULL,
 currency_scale INTEGER NOT NULL CHECK(currency_scale BETWEEN 0 AND 6),total_minor TEXT NOT NULL CHECK(total_minor GLOB '[1-9]*' AND total_minor NOT GLOB '*[^0-9]*'),
 idempotency_key TEXT NOT NULL,created_by TEXT NOT NULL,receivable_account_id TEXT,original_document_id TEXT REFERENCES receivables_documents(document_id),memo TEXT,created_at TEXT NOT NULL,
 UNIQUE(accounting_book_id,idempotency_key),UNIQUE(accounting_book_id,document_number),
 CHECK((document_kind='credit_note' AND original_document_id IS NOT NULL) OR document_kind<>'credit_note')
);
CREATE INDEX receivables_documents_party_status ON receivables_documents(accounting_book_id,party_id,status,due_date);
CREATE TABLE receivables_document_lines (
 line_id TEXT PRIMARY KEY NOT NULL,document_id TEXT NOT NULL REFERENCES receivables_documents(document_id),original_line_id TEXT REFERENCES receivables_document_lines(line_id),
 description TEXT NOT NULL,net_minor TEXT NOT NULL CHECK(net_minor GLOB '[1-9]*' AND net_minor NOT GLOB '*[^0-9]*'),
 tax_minor TEXT CHECK(tax_minor IS NULL OR tax_minor GLOB '0' OR (tax_minor GLOB '[1-9]*' AND tax_minor NOT GLOB '*[^0-9]*')),
 currency TEXT NOT NULL CHECK(length(currency)=3),currency_policy_version TEXT NOT NULL,currency_scale INTEGER NOT NULL CHECK(currency_scale BETWEEN 0 AND 6),
 revenue_account_id TEXT NOT NULL,tax_liability_account_id TEXT,
 CHECK((tax_minor IS NULL AND tax_liability_account_id IS NULL) OR (tax_minor IS NOT NULL AND tax_liability_account_id IS NOT NULL))
);
CREATE INDEX receivables_lines_document ON receivables_document_lines(document_id);
CREATE TABLE receivables_receipts (
 receipt_id TEXT PRIMARY KEY NOT NULL,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 party_id TEXT NOT NULL REFERENCES business_parties(party_id),document_number TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending_approval','posted')),
 currency TEXT NOT NULL CHECK(length(currency)=3),currency_policy_version TEXT NOT NULL,currency_scale INTEGER NOT NULL CHECK(currency_scale BETWEEN 0 AND 6),
 amount_minor TEXT NOT NULL CHECK(amount_minor GLOB '[1-9]*' AND amount_minor NOT GLOB '*[^0-9]*'),cash_account_id TEXT NOT NULL,
 effective_date TEXT NOT NULL CHECK(length(effective_date)=10),recorded_at TEXT NOT NULL,
 calendar_system TEXT NOT NULL CHECK(calendar_system IN ('ETHIOPIAN','GREGORIAN')),calendar_algorithm_version TEXT NOT NULL,
 idempotency_key TEXT NOT NULL,created_by TEXT NOT NULL,UNIQUE(accounting_book_id,idempotency_key),UNIQUE(accounting_book_id,document_number)
);
CREATE TABLE receivables_payment_allocations (
 allocation_id TEXT PRIMARY KEY NOT NULL,receipt_id TEXT NOT NULL REFERENCES receivables_receipts(receipt_id),
 invoice_id TEXT NOT NULL REFERENCES receivables_documents(document_id),amount_minor TEXT NOT NULL CHECK(amount_minor GLOB '[1-9]*' AND amount_minor NOT GLOB '*[^0-9]*'),
 status TEXT NOT NULL CHECK(status IN ('pending','posted','reversed')),idempotency_key TEXT NOT NULL UNIQUE
);
CREATE INDEX receivables_allocations_invoice ON receivables_payment_allocations(invoice_id,status);
CREATE TABLE receivables_audit_events (
 event_id TEXT PRIMARY KEY NOT NULL,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 aggregate_type TEXT NOT NULL CHECK(aggregate_type IN ('party','document','receipt')),aggregate_id TEXT NOT NULL,event_type TEXT NOT NULL,
 actor_id TEXT NOT NULL,occurred_at TEXT NOT NULL,metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json))
);
CREATE INDEX receivables_audit_scope_time ON receivables_audit_events(workspace_id,legal_entity_id,accounting_book_id,occurred_at);
CREATE TRIGGER receivables_audit_no_update BEFORE UPDATE ON receivables_audit_events BEGIN SELECT RAISE(ABORT,'receivables audit events are immutable'); END;
CREATE TRIGGER receivables_audit_no_delete BEFORE DELETE ON receivables_audit_events BEGIN SELECT RAISE(ABORT,'receivables audit events cannot be deleted'); END;
