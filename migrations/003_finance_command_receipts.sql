CREATE TABLE finance_commands (
  command_id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  command_type TEXT NOT NULL CHECK(command_type = 'transaction.record'),
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL CHECK(length(payload_hash) = 64 AND payload_hash NOT GLOB '*[^0-9a-fA-F]*'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted','rejected')),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_error_code TEXT,
  UNIQUE(entity_id, idempotency_key),
  CHECK((status = 'posted' AND journal_entry_id IS NOT NULL)
     OR (status <> 'posted' AND journal_entry_id IS NULL))
);

CREATE INDEX finance_commands_pending
  ON finance_commands(status, created_at)
  WHERE status = 'pending';
