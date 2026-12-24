CREATE TABLE accounting_audit_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json))
);

CREATE INDEX accounting_audit_events_entity_time
  ON accounting_audit_events(entity_id, occurred_at);

CREATE INDEX accounting_audit_events_aggregate
  ON accounting_audit_events(aggregate_id, occurred_at);

CREATE TRIGGER accounting_audit_event_no_update
BEFORE UPDATE ON accounting_audit_events
BEGIN SELECT RAISE(ABORT, 'accounting audit events are immutable'); END;

CREATE TRIGGER accounting_audit_event_no_delete
BEFORE DELETE ON accounting_audit_events
BEGIN SELECT RAISE(ABORT, 'accounting audit events cannot be deleted'); END;
