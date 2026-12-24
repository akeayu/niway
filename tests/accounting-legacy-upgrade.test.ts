import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, type SqliteDatabase } from "../src/storage/sqlite.js";

describe("additive legacy accounting schema upgrade", () => {
  let db: DatabaseSync;
  const load = async (id: string) => ({ id, sql: await readFile(new URL("../migrations/" + id, import.meta.url), "utf8") });

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    const legacy = await Promise.all([
      load("001_finance_and_outbox.sql"),
      load("003_finance_command_receipts.sql")
    ]);
    applyMigrations(db as unknown as SqliteDatabase, legacy);
    db.prepare("INSERT INTO entities(id,display_name,base_currency,created_at) VALUES(?,?,?,?)")
      .run("legacy-entity-1", "Synthetic legacy entity", "ETB", "2024-01-01T00:00:00Z");
    db.prepare("INSERT INTO accounts(id,entity_id,code,name,account_type,currency,created_at) VALUES(?,?,?,?,?,?,?)")
      .run("legacy-cash", "legacy-entity-1", "1000", "Cash", "asset", "ETB", "2024-01-01T00:00:00Z");
    db.prepare("INSERT INTO accounts(id,entity_id,code,name,account_type,currency,created_at) VALUES(?,?,?,?,?,?,?)")
      .run("legacy-income", "legacy-entity-1", "4000", "Income", "income", "ETB", "2024-01-01T00:00:00Z");
    db.prepare("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference) VALUES(?,?,?,?,?,?,?,?)")
      .run("legacy-journal-1", "legacy-entity-1", "legacy-key-1", "2024-01-01", "2024-01-01T10:00:00Z", "GREGORIAN", "gc-v1", "legacy-import");
    const line = db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)");
    line.run("legacy-line-1", "legacy-journal-1", "legacy-entity-1", "legacy-cash", "ETB", 5000, 0);
    line.run("legacy-line-2", "legacy-journal-1", "legacy-entity-1", "legacy-income", "ETB", 0, 5000);
    db.prepare("UPDATE journal_entries SET status='posted',posted_at=?,content_hash=? WHERE id=?")
      .run("2024-01-01T10:01:00Z", "a".repeat(64), "legacy-journal-1");
  });

  afterEach(() => db.close());

  it("preserves existing entities, posted journals, lines and receipts while adding explicit mapping storage", async () => {
    const additive = await Promise.all([
      load("008_accounting_audit_events.sql"),
      load("009_legacy_entity_book_mapping.sql")
    ]);
    applyMigrations(db as unknown as SqliteDatabase, additive);
    expect(db.prepare("SELECT COUNT(*) AS n FROM entities").get()).toMatchObject({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE status='posted'").get()).toMatchObject({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM journal_lines").get()).toMatchObject({ n: 2 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM accounting_legacy_entity_book_mappings").get()).toMatchObject({ n: 0 });
    expect(db.prepare("SELECT id,content_hash FROM journal_entries WHERE id='legacy-journal-1'").get())
      .toMatchObject({ id: "legacy-journal-1", content_hash: "a".repeat(64) });
  });

  it("requires a verified explicit mapping and never derives a book from a legacy entity ID", async () => {
    const additive = await Promise.all([
      load("008_accounting_audit_events.sql"),
      load("009_legacy_entity_book_mapping.sql")
    ]);
    applyMigrations(db as unknown as SqliteDatabase, additive);
    expect(() => db.prepare("INSERT INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?)")
      .run("legacy-entity-1", "", "legal-1", "book-1", "v1", "2026-12-24T00:00:00Z", "owner-1")).toThrow();
    db.prepare("INSERT INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?)")
      .run("legacy-entity-1", "workspace-1", "legal-1", "book-statutory", "legacy-map-v1", "2026-12-24T00:00:00Z", "owner-1");
    expect(db.prepare("SELECT workspace_id,legal_entity_id,accounting_book_id,mapping_version,verified_by FROM accounting_legacy_entity_book_mappings WHERE legacy_entity_id=?")
      .get("legacy-entity-1")).toMatchObject({
        workspace_id: "workspace-1", legal_entity_id: "legal-1", accounting_book_id: "book-statutory",
        mapping_version: "legacy-map-v1", verified_by: "owner-1"
      });
  });
});
