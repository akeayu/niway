-- Additive legacy mapping only. Existing entity/journal rows are never auto-assigned.
CREATE TABLE accounting_legacy_entity_book_mappings (
  legacy_entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(id),
  workspace_id TEXT NOT NULL,
  legal_entity_id TEXT NOT NULL,
  branch_id TEXT,
  accounting_book_id TEXT NOT NULL,
  mapping_version TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  CHECK(length(trim(workspace_id)) > 0),
  CHECK(length(trim(legal_entity_id)) > 0),
  CHECK(length(trim(accounting_book_id)) > 0),
  CHECK(length(trim(mapping_version)) > 0),
  CHECK(length(trim(verified_by)) > 0),
  CHECK(length(verified_at) >= 20)
);

CREATE INDEX accounting_legacy_mapping_book
  ON accounting_legacy_entity_book_mappings(accounting_book_id, legal_entity_id);
