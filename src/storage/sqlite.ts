import { createHash } from "node:crypto";
import type { JournalEntryInput, PostedJournalEntry } from "../ledger/ledger.js";
import type { LedgerRepository, LedgerTransaction } from "../ledger/posting-service.js";

export type SqlValue = string | number | bigint | null | Uint8Array;
export interface SqlStatement {
  run(...values: SqlValue[]): { changes: number | bigint };
  get(...values: SqlValue[]): unknown;
  all(...values: SqlValue[]): unknown[];
}
export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
}

export interface SqlMigration { readonly id: string; readonly sql: string; }
export interface AppliedMigration { readonly id: string; readonly checksum: string; }

function rows<T>(value: unknown): T[] { return value as T[]; }
function row<T>(value: unknown): T | undefined { return value as T | undefined; }
function changedExactlyOne(value: number | bigint): boolean { return value === 1 || value === 1n; }
const SQLITE_INT64_MIN = -(1n << 63n);
const SQLITE_INT64_MAX = (1n << 63n) - 1n;
function assertSqliteInt64(value: bigint, field: string): void { if (value < SQLITE_INT64_MIN || value > SQLITE_INT64_MAX) throw new Error(field + " exceeds SQLite signed 64-bit INTEGER range."); }
function checksum(sql: string): string { return createHash("sha256").update(sql).digest("hex"); }

/** Applies ordered, immutable migrations. A changed historical migration fails closed. */
export function applyMigrations(db: SqliteDatabase, migrations: readonly SqlMigration[]): AppliedMigration[] {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const ordered = [...migrations].sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set<string>();
  for (const migration of ordered) {
    if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/.test(migration.id) || seen.has(migration.id)) throw new Error("Invalid or duplicate migration id: " + migration.id);
    seen.add(migration.id);
    if (!migration.sql.trim()) throw new Error("Migration SQL cannot be empty: " + migration.id);
    const digest = checksum(migration.sql);
    const existing = row<{ checksum: string }>(db.prepare("SELECT checksum FROM schema_migrations WHERE id = ?").get(migration.id));
    if (existing) {
      if (existing.checksum !== digest) throw new Error("Applied migration checksum mismatch: " + migration.id);
      continue;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations(id, checksum, applied_at) VALUES(?, ?, ?)").run(migration.id, digest, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* retain original migration error */ }
      throw error;
    }
  }
  return rows<AppliedMigration>(db.prepare("SELECT id, checksum FROM schema_migrations ORDER BY id").all());
}

interface EntryRow {
  id: string; entity_id: string; idempotency_key: string; effective_date: string; recorded_at: string;
  calendar_system: "ETHIOPIAN" | "GREGORIAN"; calendar_algorithm_version: string; source_reference: string;
  posted_at: string; content_hash: string; reverses_entry_id: string | null;
}
interface LineRow { account_id: string; currency: string; debit_minor: number | bigint; credit_minor: number | bigint; memo: string | null; }

function mapPosted(db: SqliteDatabase, r: EntryRow): PostedJournalEntry {
  const lines = rows<LineRow>(db.prepare("SELECT account_id, currency, debit_minor, credit_minor, memo FROM journal_lines WHERE journal_entry_id = ? ORDER BY id").all(r.id));
  return Object.freeze({
    id: r.id, entityId: r.entity_id, idempotencyKey: r.idempotency_key, effectiveDate: r.effective_date,
    recordedAt: r.recorded_at, calendarSystem: r.calendar_system, calendarAlgorithmVersion: r.calendar_algorithm_version,
    sourceReference: r.source_reference,
    ...(r.reverses_entry_id === null ? {} : { reversesEntryId: r.reverses_entry_id }),
    lines: Object.freeze(lines.map(l => Object.freeze({
      accountId: l.account_id, currency: l.currency as PostedJournalEntry["lines"][number]["currency"],
      debitMinor: BigInt(l.debit_minor), creditMinor: BigInt(l.credit_minor), ...(l.memo === null ? {} : { memo: l.memo })
    }))),
    status: "posted", postedAt: r.posted_at, contentHash: r.content_hash
  });
}

/**
 * SQLite-backed LedgerRepository. The supplied connection must be private to the
 * application process and configured with foreign_keys=ON. Calls sharing this
 * repository are serialized before BEGIN IMMEDIATE so concurrent commands cannot
 * overlap transactions on one SQLite connection.
 */
export class SqliteLedgerRepository implements LedgerRepository {
  private transactionTail: Promise<void> = Promise.resolve();
  constructor(private readonly db: SqliteDatabase) {
    this.db.exec("PRAGMA foreign_keys = ON");
  }

  async transaction<T>(work: (tx: LedgerTransaction) => Promise<T>): Promise<T> {
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    const previous = this.transactionTail;
    this.transactionTail = previous.then(() => turn);
    await previous;
    try {
      this.db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      release();
      throw error;
    }
    const tx: LedgerTransaction = {
      findPostedByIdempotencyKey: async (entityId, key) => {
        const found = row<EntryRow>(this.db.prepare("SELECT id, entity_id, idempotency_key, effective_date, recorded_at, calendar_system, calendar_algorithm_version, source_reference, posted_at, content_hash, reverses_entry_id FROM journal_entries WHERE entity_id = ? AND idempotency_key = ? AND status = 'posted'").get(entityId, key));
        return found ? mapPosted(this.db, found) : null;
      },
      findPostedById: async entryId => {
        const found = row<EntryRow>(this.db.prepare("SELECT id, entity_id, idempotency_key, effective_date, recorded_at, calendar_system, calendar_algorithm_version, source_reference, posted_at, content_hash, reverses_entry_id FROM journal_entries WHERE id = ? AND status = 'posted'").get(entryId));
        return found ? mapPosted(this.db, found) : null;
      },
      assertAccountsBelongToEntity: async (entityId, accountLines) => {
        for (const item of accountLines) {
          const found = row<{ id: string }>(this.db.prepare("SELECT id FROM accounts WHERE id = ? AND entity_id = ? AND currency = ? AND is_active = 1").get(item.accountId, entityId, item.currency));
          if (!found) throw new Error("Account is missing, inactive, wrong entity, or wrong currency: " + item.accountId);
        }
      },
      persistFinanceCommandReceipt: async receipt => {
        const updated = this.db.prepare("UPDATE finance_commands SET status='posted',journal_entry_id=?,updated_at=?,last_error_code=NULL WHERE command_id=? AND entity_id=? AND idempotency_key=? AND payload_hash=? AND status='pending'")
          .run(receipt.journalEntryId, receipt.updatedAt, receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.payloadHash);
        if (changedExactlyOne(updated.changes)) return;
        const existing = row<{status:string;journal_entry_id:string|null;entity_id:string;idempotency_key:string;payload_hash:string}>(this.db.prepare("SELECT status,journal_entry_id,entity_id,idempotency_key,payload_hash FROM finance_commands WHERE command_id=?").get(receipt.commandId));
        if (existing) {
          if (existing.status === "posted" && existing.journal_entry_id === receipt.journalEntryId && existing.entity_id === receipt.entityId && existing.idempotency_key === receipt.idempotencyKey && existing.payload_hash === receipt.payloadHash) return;
          throw new Error("Finance command receipt conflicts with the atomic journal posting.");
        }
        this.db.prepare("INSERT INTO finance_commands(command_id,entity_id,idempotency_key,command_type,payload_json,payload_hash,status,journal_entry_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'posted',?,?,?)")
          .run(receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.commandType, receipt.payloadJson, receipt.payloadHash, receipt.journalEntryId, receipt.createdAt, receipt.updatedAt);
      },
      appendAccountingAuditEvent: async event => {
        const inserted = this.db.prepare("INSERT OR IGNORE INTO accounting_audit_events(event_id,entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json) VALUES(?,?,?,?,?,?,?)")
          .run(event.eventId, event.entityId, event.aggregateId, event.eventType, event.actorId, event.occurredAt, event.metadataJson);
        if (changedExactlyOne(inserted.changes)) return;
        const existing = row<{entity_id:string;aggregate_id:string;event_type:string;actor_id:string;occurred_at:string;metadata_json:string}>(this.db.prepare("SELECT entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json FROM accounting_audit_events WHERE event_id=?").get(event.eventId));
        if (!existing || existing.entity_id !== event.entityId || existing.aggregate_id !== event.aggregateId || existing.event_type !== event.eventType || existing.actor_id !== event.actorId || existing.occurred_at !== event.occurredAt || existing.metadata_json !== event.metadataJson) {
          throw new Error("Accounting audit event ID reused with different event content.");
        }
      },
      enqueueOutboxCommand: async command => {
        const payload = JSON.stringify(command.payload);
        const result = this.db.prepare("INSERT OR IGNORE INTO sync_outbox(command_id,idempotency_key,aggregate_id,aggregate_version,command_type,payload_json,created_at,status,attempts) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(command.commandId, command.idempotencyKey, command.aggregateId, command.aggregateVersion, command.commandType, payload, command.createdAt, command.status, command.attempts);
        if (changedExactlyOne(result.changes)) return "inserted" as const;
        const existing = row<{command_id:string;aggregate_id:string;aggregate_version:number;command_type:string;payload_json:string}>(this.db.prepare("SELECT command_id,aggregate_id,aggregate_version,command_type,payload_json FROM sync_outbox WHERE idempotency_key=?").get(command.idempotencyKey));
        if (!existing || existing.command_id !== command.commandId || existing.aggregate_id !== command.aggregateId || existing.aggregate_version !== command.aggregateVersion || existing.command_type !== command.commandType || existing.payload_json !== payload) {
          throw new Error("Outbox idempotency key reused with a different command payload.");
        }
        return "duplicate" as const;
      },
      insertPostedEntry: async entry => {
        entry.lines.forEach(line => { assertSqliteInt64(line.debitMinor, "Debit amount"); assertSqliteInt64(line.creditMinor, "Credit amount"); });
        this.db.prepare("INSERT INTO journal_entries(id, entity_id, idempotency_key, effective_date, recorded_at, calendar_system, calendar_algorithm_version, source_reference, reverses_entry_id, status, posted_at, content_hash) VALUES(?,?,?,?,?,?,?,?,?, 'draft', NULL, NULL)")
          .run(entry.id, entry.entityId, entry.idempotencyKey, entry.effectiveDate, entry.recordedAt, entry.calendarSystem, entry.calendarAlgorithmVersion, entry.sourceReference, entry.reversesEntryId ?? null);
        const insert = this.db.prepare("INSERT INTO journal_lines(id, journal_entry_id, entity_id, account_id, currency, debit_minor, credit_minor, memo) VALUES(?,?,?,?,?,?,?,?)");
        entry.lines.forEach((line, index) => insert.run(entry.id + ":" + index, entry.id, entry.entityId, line.accountId, line.currency, line.debitMinor, line.creditMinor, line.memo ?? null));
        const result = this.db.prepare("UPDATE journal_entries SET status = 'posted', posted_at = ?, content_hash = ? WHERE id = ? AND status = 'draft'").run(entry.postedAt, entry.contentHash, entry.id);
        if (!changedExactlyOne(result.changes)) throw new Error("Journal posting did not update exactly one draft.");
      }
    };
    try {
      const result = await work(tx);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* retain original transaction error */ }
      throw error;
    } finally {
      release();
    }
  }
}
