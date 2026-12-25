-- PostgreSQL runtime schema for the canonical accounting UoW integration.
-- Additive schema; does not create or replace the legacy application ledger.
CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY,base_currency TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,entity_id TEXT NOT NULL,currency TEXT NOT NULL,is_active INTEGER NOT NULL DEFAULT 1,is_posting INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS accounting_legacy_entity_book_mappings(
 legacy_entity_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 mapping_version TEXT NOT NULL,verified_at TEXT NOT NULL,verified_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounting_currency_policies(
 currency TEXT NOT NULL,version TEXT NOT NULL,scale INTEGER NOT NULL CHECK(scale BETWEEN 0 AND 6),
 rounding_mode TEXT NOT NULL CHECK(rounding_mode IN ('half_up','half_even','toward_zero','away_from_zero')),
 effective_from TEXT NOT NULL,effective_to TEXT,PRIMARY KEY(currency,version)
);
CREATE TABLE IF NOT EXISTS accounting_exchange_rate_snapshots(
 id TEXT PRIMARY KEY,base_currency TEXT NOT NULL,quote_currency TEXT NOT NULL,numerator TEXT NOT NULL,denominator TEXT NOT NULL,
 source TEXT NOT NULL,observed_at TEXT NOT NULL,captured_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounting_fiscal_periods(
 period_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 start_date TEXT NOT NULL,end_date TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('open','soft_closed','closed')),
 version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL,
 UNIQUE(workspace_id,legal_entity_id,accounting_book_id,start_date,end_date)
);
CREATE INDEX IF NOT EXISTS accounting_fiscal_period_scope_date ON accounting_fiscal_periods(workspace_id,legal_entity_id,accounting_book_id,start_date,end_date,status);
CREATE TABLE IF NOT EXISTS accounting_approval_policies(
 policy_id TEXT NOT NULL,version TEXT NOT NULL,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 require_maker_checker INTEGER NOT NULL,minimum_approvals INTEGER NOT NULL,allow_self_approval INTEGER NOT NULL,effective_from TEXT NOT NULL,effective_to TEXT,
 PRIMARY KEY(policy_id,version)
);
CREATE INDEX IF NOT EXISTS accounting_approval_policy_scope_date ON accounting_approval_policies(workspace_id,legal_entity_id,accounting_book_id,effective_from,effective_to);
CREATE TABLE IF NOT EXISTS accounting_approval_decisions(
 decision_id TEXT PRIMARY KEY,command_id TEXT NOT NULL,actor_id TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('approved','rejected','returned_for_edit')),
 reason TEXT NOT NULL,decided_at TEXT NOT NULL,policy_version TEXT NOT NULL,UNIQUE(command_id,actor_id,decision_id)
);
CREATE INDEX IF NOT EXISTS accounting_approval_decisions_command ON accounting_approval_decisions(command_id,decided_at);
CREATE TABLE IF NOT EXISTS accounting_command_receipts(
 command_id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL,accounting_book_id TEXT NOT NULL,payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64),
 status TEXT NOT NULL CHECK(status IN ('pending_approval','approved','rejected','posted')),revision INTEGER NOT NULL,journal_id TEXT,updated_at TEXT NOT NULL,
 UNIQUE(accounting_book_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS accounting_posted_journals(
 journal_id TEXT PRIMARY KEY,accounting_book_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,command_json TEXT NOT NULL,
 posted_at TEXT NOT NULL,content_hash TEXT NOT NULL CHECK(length(content_hash)=64),UNIQUE(accounting_book_id,idempotency_key),
 CHECK(jsonb_typeof(command_json::jsonb)='object')
);
CREATE TABLE IF NOT EXISTS accounting_outbox_events(
 event_id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,aggregate_id TEXT NOT NULL,aggregate_version INTEGER NOT NULL,
 event_type TEXT NOT NULL,occurred_at TEXT NOT NULL,payload_json TEXT NOT NULL,CHECK(jsonb_typeof(payload_json::jsonb)='object')
);
CREATE TABLE IF NOT EXISTS accounting_uow_audit_events(
 event_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,legal_entity_id TEXT NOT NULL,branch_id TEXT,accounting_book_id TEXT NOT NULL,
 aggregate_type TEXT NOT NULL CHECK(aggregate_type IN ('journal','accounting_command','accounting_period','approval')),
 aggregate_id TEXT NOT NULL,event_type TEXT NOT NULL,actor_id TEXT NOT NULL,occurred_at TEXT NOT NULL,reason TEXT,metadata_json TEXT NOT NULL,
 CHECK(jsonb_typeof(metadata_json::jsonb)='object')
);
CREATE INDEX IF NOT EXISTS accounting_uow_audit_scope_time ON accounting_uow_audit_events(workspace_id,legal_entity_id,accounting_book_id,occurred_at);
CREATE OR REPLACE FUNCTION accounting_uow_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'accounting audit events are immutable'; END; $$;
DROP TRIGGER IF EXISTS accounting_uow_audit_no_update ON accounting_uow_audit_events;
CREATE TRIGGER accounting_uow_audit_no_update BEFORE UPDATE OR DELETE ON accounting_uow_audit_events FOR EACH ROW EXECUTE FUNCTION accounting_uow_audit_immutable();
