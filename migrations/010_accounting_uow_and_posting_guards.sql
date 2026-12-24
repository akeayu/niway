-- Canonical accounting UoW records. Additive: legacy ledger tables are untouched.
CREATE TABLE accounting_currency_policies (
  currency TEXT NOT NULL CHECK(length(currency)=3 AND currency=upper(currency)),
  version TEXT NOT NULL,
  scale INTEGER NOT NULL CHECK(scale BETWEEN 0 AND 6),
  rounding_mode TEXT NOT NULL CHECK(rounding_mode IN ('half_up','half_even','toward_zero','away_from_zero')),
  effective_from TEXT NOT NULL CHECK(length(effective_from)=10),
  effective_to TEXT CHECK(effective_to IS NULL OR (length(effective_to)=10 AND effective_to>=effective_from)),
  PRIMARY KEY(currency,version)
);
CREATE TABLE accounting_exchange_rate_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  base_currency TEXT NOT NULL CHECK(length(base_currency)=3),
  quote_currency TEXT NOT NULL CHECK(length(quote_currency)=3 AND quote_currency<>base_currency),
  numerator TEXT NOT NULL CHECK(numerator GLOB '[1-9]*' AND numerator NOT GLOB '*[^0-9]*'),
  denominator TEXT NOT NULL CHECK(denominator GLOB '[1-9]*' AND denominator NOT GLOB '*[^0-9]*'),
  source TEXT NOT NULL CHECK(length(trim(source))>0),
  observed_at TEXT NOT NULL,
  captured_at TEXT NOT NULL
);
CREATE TABLE accounting_fiscal_periods (
  period_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  legal_entity_id TEXT NOT NULL,
  branch_id TEXT,
  accounting_book_id TEXT NOT NULL,
  start_date TEXT NOT NULL CHECK(length(start_date)=10),
  end_date TEXT NOT NULL CHECK(length(end_date)=10 AND end_date>=start_date),
  status TEXT NOT NULL CHECK(status IN ('open','soft_closed','closed')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id,legal_entity_id,accounting_book_id,start_date,end_date)
);
CREATE INDEX accounting_fiscal_period_scope_date ON accounting_fiscal_periods(
 workspace_id,legal_entity_id,accounting_book_id,start_date,end_date,status
);
CREATE TABLE accounting_approval_policies (
  policy_id TEXT NOT NULL,
  version TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  legal_entity_id TEXT NOT NULL,
  branch_id TEXT,
  accounting_book_id TEXT NOT NULL,
  require_maker_checker INTEGER NOT NULL CHECK(require_maker_checker IN (0,1)),
  minimum_approvals INTEGER NOT NULL CHECK(minimum_approvals BETWEEN 0 AND 10),
  allow_self_approval INTEGER NOT NULL CHECK(allow_self_approval IN (0,1)),
  effective_from TEXT NOT NULL CHECK(length(effective_from)=10),
  effective_to TEXT CHECK(effective_to IS NULL OR (length(effective_to)=10 AND effective_to>=effective_from)),
  PRIMARY KEY(policy_id,version)
);
CREATE INDEX accounting_approval_policy_scope_date ON accounting_approval_policies(
 workspace_id,legal_entity_id,accounting_book_id,effective_from,effective_to
);
CREATE TABLE accounting_approval_decisions (
  decision_id TEXT PRIMARY KEY NOT NULL,
  command_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('approved','rejected','returned_for_edit')),
  reason TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  UNIQUE(command_id,actor_id,decision_id)
);
CREATE INDEX accounting_approval_decisions_command ON accounting_approval_decisions(command_id,decided_at);
CREATE TABLE accounting_command_receipts (
  command_id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL,
  accounting_book_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64),
  status TEXT NOT NULL CHECK(status IN ('pending_approval','approved','rejected','posted')),
  revision INTEGER NOT NULL CHECK(revision>0),
  journal_id TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(accounting_book_id,idempotency_key)
);
CREATE TABLE accounting_posted_journals (
  journal_id TEXT PRIMARY KEY NOT NULL,
  accounting_book_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  command_json TEXT NOT NULL CHECK(json_valid(command_json)),
  posted_at TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
  UNIQUE(accounting_book_id,idempotency_key)
);
CREATE TABLE accounting_outbox_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL CHECK(aggregate_version>=0),
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json))
);

CREATE TABLE accounting_uow_audit_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  legal_entity_id TEXT NOT NULL,
  branch_id TEXT,
  accounting_book_id TEXT NOT NULL,
  aggregate_type TEXT NOT NULL CHECK(aggregate_type IN ('journal','accounting_command','accounting_period','approval')),
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  reason TEXT,
  metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json))
);
CREATE INDEX accounting_uow_audit_scope_time ON accounting_uow_audit_events(
 workspace_id,legal_entity_id,accounting_book_id,occurred_at
);
CREATE TRIGGER accounting_uow_audit_no_update BEFORE UPDATE ON accounting_uow_audit_events
BEGIN SELECT RAISE(ABORT,'accounting audit events are immutable'); END;
CREATE TRIGGER accounting_uow_audit_no_delete BEFORE DELETE ON accounting_uow_audit_events
BEGIN SELECT RAISE(ABORT,'accounting audit events cannot be deleted'); END;
