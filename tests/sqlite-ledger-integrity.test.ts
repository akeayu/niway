import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postJournalEntry, type AtomicPostingEffects } from "../src/ledger/posting-service.js";
import { applyMigrations, SqliteLedgerRepository, type SqliteDatabase } from "../src/storage/sqlite.js";
import type { JournalEntryInput } from "../src/ledger/ledger.js";

const migration = {
  id: "001_finance_and_outbox.sql",
  sql: readFileSync(new URL("../migrations/001_finance_and_outbox.sql", import.meta.url), "utf8"),
};
const accountingMigrations = [
  migration,
  { id: "003_finance_command_receipts.sql", sql: readFileSync(new URL("../migrations/003_finance_command_receipts.sql", import.meta.url), "utf8") },
  { id: "008_accounting_audit_events.sql", sql: readFileSync(new URL("../migrations/008_accounting_audit_events.sql", import.meta.url), "utf8") },
];

describe("real SQLite ledger integrity", () => {
  let db: DatabaseSync;
  let repository: SqliteLedgerRepository;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    applyMigrations(db as unknown as SqliteDatabase, accountingMigrations);
    db.prepare("INSERT INTO entities(id, display_name, base_currency, created_at) VALUES(?,?,?,?)")
      .run("personal", "Synthetic personal entity", "ETB", "2026-12-10T00:00:00Z");
    db.prepare("INSERT INTO entities(id, display_name, base_currency, created_at) VALUES(?,?,?,?)")
      .run("business", "Synthetic business entity", "ETB", "2026-12-10T00:00:00Z");
    const account = db.prepare("INSERT INTO accounts(id, entity_id, code, name, account_type, currency, created_at) VALUES(?,?,?,?,?,?,?)");
    account.run("cash", "personal", "1000", "Cash", "asset", "ETB", "2026-12-10T00:00:00Z");
    account.run("income", "personal", "4000", "Income", "income", "ETB", "2026-12-10T00:00:00Z");
    account.run("business-cash", "business", "1000", "Business cash", "asset", "ETB", "2026-12-10T00:00:00Z");
    repository = new SqliteLedgerRepository(db as unknown as SqliteDatabase);
  });

  afterEach(() => db.close());

  const entry = (overrides: Partial<JournalEntryInput> = {}): JournalEntryInput => ({
    id: "journal-1",
    entityId: "personal",
    idempotencyKey: "once-1",
    effectiveDate: "2026-12-10",
    recordedAt: "2026-12-10T08:00:00Z",
    calendarSystem: "GREGORIAN",
    calendarAlgorithmVersion: "gregorian-v1",
    sourceReference: "synthetic-test",
    lines: [
      { accountId: "cash", currency: "ETB" as never, debitMinor: 12500n, creditMinor: 0n },
      { accountId: "income", currency: "ETB" as never, debitMinor: 0n, creditMinor: 12500n },
    ],
    ...overrides,
  });

  const post = (value = entry(), effects?: AtomicPostingEffects) => postJournalEntry(value, repository, () => "2026-12-10T08:01:00Z", effects);
  const effects = (journalId = "journal-1"): AtomicPostingEffects => ({
    commandReceipt: { commandId: "command-1", entityId: "personal", idempotencyKey: "once-1", commandType: "transaction.record", payloadJson: JSON.stringify({ journalId }), payloadHash: "a".repeat(64), journalEntryId: journalId, createdAt: "2026-12-10T08:00:00Z", updatedAt: "2026-12-10T08:01:00Z" },
    auditEvent: { eventId: "audit-1", entityId: "personal", aggregateId: journalId, eventType: "journal.posted", actorId: "owner-1", occurredAt: "2026-12-10T08:01:00Z", metadataJson: JSON.stringify({ source: "test" }) },
    outboxCommand: { commandId: "outbox-1", idempotencyKey: "outbox-once-1", aggregateId: journalId, aggregateVersion: 1, commandType: "journal.post", payload: { journalId }, createdAt: "2026-12-10T08:01:00Z", status: "pending", attempts: 0 }
  });
  const count = (table: "journal_entries" | "journal_lines") =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("applies the real migration once and safely replays it", () => {
    expect(applyMigrations(db as unknown as SqliteDatabase, [migration])).toHaveLength(1);
    expect(applyMigrations(db as unknown as SqliteDatabase, [migration])).toHaveLength(1);
    expect(db.prepare("PRAGMA foreign_keys").get()).toMatchObject({ foreign_keys: 1 });
  });

  it("fails closed when an already-applied migration checksum changes", () => {
    expect(() => applyMigrations(db as unknown as SqliteDatabase, [{ ...migration, sql: migration.sql + "\\n-- mutated history" }]))
      .toThrow(/checksum mismatch/i);
  });

  it("rejects an unbalanced journal at the SQLite posting trigger", () => {
    db.prepare("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference) VALUES(?,?,?,?,?,?,?,?)")
      .run("bad", "personal", "bad-key", "2026-12-10", "2026-12-10T08:00:00Z", "GREGORIAN", "v1", "synthetic");
    db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("bad:1", "bad", "personal", "cash", "ETB", 100n, 0n);
    db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("bad:2", "bad", "personal", "income", "ETB", 0n, 99n);
    expect(() => db.prepare("UPDATE journal_entries SET status='posted',posted_at=?,content_hash=? WHERE id='bad'")
      .run("2026-12-10T08:01:00Z", "a".repeat(64))).toThrow(/not balanced/i);
    expect(db.prepare("SELECT status FROM journal_entries WHERE id='bad'").get()).toMatchObject({ status: "draft" });
  });

  it("enforces foreign-key, account-currency, and entry-entity consistency", () => {
    expect(() => db.prepare("INSERT INTO accounts(id,entity_id,code,name,account_type,currency,created_at) VALUES(?,?,?,?,?,?,?)")
      .run("bad-account", "missing-entity", "x", "x", "asset", "ETB", "now")).toThrow();
    db.prepare("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference) VALUES(?,?,?,?,?,?,?,?)")
      .run("wrong-entity", "business", "wrong-entity-key", "2026-12-10", "2026-12-10T08:00:00Z", "GREGORIAN", "v1", "synthetic");
    expect(() => db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("wrong-line", "wrong-entity", "business", "cash", "ETB", 100n, 0n)).toThrow();
    expect(() => db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("wrong-currency", "wrong-entity", "business", "business-cash", "USD", 100n, 0n)).toThrow();
  });

  it("rolls back the whole posting when a later line references an invalid account", async () => {
    const invalid = entry({ lines: [
      { accountId: "cash", currency: "ETB" as never, debitMinor: 500n, creditMinor: 0n },
      { accountId: "not-an-account", currency: "ETB" as never, debitMinor: 0n, creditMinor: 500n },
    ] });
    await expect(post(invalid)).rejects.toThrow(/account is missing/i);
    expect(count("journal_entries")).toBe(0);
    expect(count("journal_lines")).toBe(0);
  });

  it("makes same-payload idempotent replay a no-op and rejects key reuse with a different payload", async () => {
    const first = await post();
    const replay = await post();
    expect(first.status).toBe("posted");
    expect(replay.status).toBe("duplicate");
    expect(replay.entry.id).toBe(first.entry.id);
    expect(count("journal_entries")).toBe(1);
    expect(count("journal_lines")).toBe(2);
    await expect(post(entry({ id: "journal-different", lines: [
      { accountId: "cash", currency: "ETB" as never, debitMinor: 13000n, creditMinor: 0n },
      { accountId: "income", currency: "ETB" as never, debitMinor: 0n, creditMinor: 13000n },
    ] }))).rejects.toThrow(/different journal payload/i);
    expect(count("journal_entries")).toBe(1);
  });

  it("prevents updates, deletes, and late line insertion after posting", async () => {
    await post();
    expect(() => db.prepare("UPDATE journal_entries SET source_reference='tampered' WHERE id='journal-1'").run())
      .toThrow(/immutable/i);
    expect(() => db.prepare("DELETE FROM journal_entries WHERE id='journal-1'").run())
      .toThrow(/cannot be deleted/i);
    expect(() => db.prepare("UPDATE journal_lines SET memo='tampered' WHERE id='journal-1:0'").run())
      .toThrow(/immutable/i);
    expect(() => db.prepare("DELETE FROM journal_lines WHERE id='journal-1:0'").run())
      .toThrow(/cannot be deleted/i);
    expect(() => db.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("late-line", "journal-1", "personal", "cash", "ETB", 1n, 0n)).toThrow(/cannot add lines/i);
  });

  it("persists and enforces exact reversal linkage and one-reversal uniqueness", async () => {
    await post();
    const reversal = entry({
      id: "journal-reversal",
      idempotencyKey: "reverse-once",
      sourceReference: "synthetic-reversal",
      reversesEntryId: "journal-1",
      lines: [
        { accountId: "cash", currency: "ETB" as never, debitMinor: 0n, creditMinor: 12500n },
        { accountId: "income", currency: "ETB" as never, debitMinor: 12500n, creditMinor: 0n },
      ],
    });
    const result = await post(reversal);
    expect(result.status).toBe("posted");
    expect(db.prepare("SELECT reverses_entry_id FROM journal_entries WHERE id='journal-reversal'").get())
      .toMatchObject({ reverses_entry_id: "journal-1" });
    await expect(post(entry({
      id: "journal-reversal-2",
      idempotencyKey: "reverse-twice",
      reversesEntryId: "journal-1",
      lines: reversal.lines,
    }))).rejects.toThrow();
    const crossEntity = entry({
      id: "cross-entity-reversal",
      entityId: "business",
      idempotencyKey: "cross-reversal",
      reversesEntryId: "journal-1",
      lines: [
        { accountId: "business-cash", currency: "ETB" as never, debitMinor: 0n, creditMinor: 12500n },
        { accountId: "business-cash", currency: "ETB" as never, debitMinor: 12500n, creditMinor: 0n },
      ],
    });
    await expect(post(crossEntity)).rejects.toThrow(/entity/i);
  });

  it("stores signed 64-bit boundary values exactly and rejects overflow before insertion", async () => {
    const maximum = 9223372036854775807n;
    const boundary = entry({ id: "boundary", idempotencyKey: "boundary-key", lines: [
      { accountId: "cash", currency: "ETB" as never, debitMinor: maximum, creditMinor: 0n },
      { accountId: "income", currency: "ETB" as never, debitMinor: 0n, creditMinor: maximum },
    ] });
    await post(boundary);
    const read = db.prepare("SELECT debit_minor FROM journal_lines WHERE id='boundary:0'");
    read.setReadBigInts(true);
    expect((read.get() as { debit_minor: bigint }).debit_minor).toBe(maximum);
    await expect(post(entry({ id: "overflow", idempotencyKey: "overflow-key", lines: [
      { accountId: "cash", currency: "ETB" as never, debitMinor: maximum + 1n, creditMinor: 0n },
      { accountId: "income", currency: "ETB" as never, debitMinor: 0n, creditMinor: maximum + 1n },
    ] }))).rejects.toThrow(/signed 64-bit/i);
    expect(count("journal_entries")).toBe(1);
  });

  it("rolls back entry and all lines when SQLite fails after the inserts but before posting", async () => {
    db.exec(`CREATE TRIGGER injected_posting_failure
      BEFORE UPDATE OF status ON journal_entries
      WHEN OLD.status = 'draft' AND NEW.status = 'posted'
      BEGIN SELECT RAISE(ABORT, 'injected posting failure after inserts'); END;`);
    await expect(post()).rejects.toThrow(/injected posting failure after inserts/i);
    expect(count("journal_entries")).toBe(0);
    expect(count("journal_lines")).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE idempotency_key='once-1'")
      .get()).toMatchObject({ n: 0 });
  });

 
  it("commits journal, finance receipt, audit event and outbox command in one real SQLite transaction", async () => {
    const result = await post(entry(), effects());
    expect(result.status).toBe("posted");
    expect(count("journal_entries")).toBe(1);
    expect(count("journal_lines")).toBe(2);
    expect((db.prepare("SELECT COUNT(*) AS n FROM finance_commands").get() as {n:number}).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM accounting_audit_events").get() as {n:number}).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get() as {n:number}).n).toBe(1);
  });

  it("rolls back journal, receipt, audit and outbox together when outbox insertion fails", async () => {
    db.exec("CREATE TRIGGER fail_accounting_outbox BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT, 'injected outbox failure'); END;");
    await expect(post(entry(), effects())).rejects.toThrow(/injected outbox failure/i);
    expect(count("journal_entries")).toBe(0);
    expect(count("journal_lines")).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM finance_commands").get() as {n:number}).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM accounting_audit_events").get() as {n:number}).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get() as {n:number}).n).toBe(0);
  });

  it("serializes concurrent identical posting requests into one posted journal and one duplicate", async () => {
    const sameCommand = entry();
    const results = await Promise.all([post(sameCommand), post(sameCommand)]);
    expect(results.map(result => result.status).sort()).toEqual(["duplicate", "posted"]);
    expect(results[0].entry.id).toBe("journal-1");
    expect(results[1].entry.id).toBe("journal-1");
    expect(count("journal_entries")).toBe(1);
    expect(count("journal_lines")).toBe(2);
    expect(db.prepare("SELECT status FROM journal_entries WHERE id='journal-1'")
      .get()).toMatchObject({ status: "posted" });
  });
});
