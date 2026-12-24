import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from "@capacitor-community/sqlite";
import type { JournalEntryInput, PostedJournalEntry } from "../ledger/ledger.js";
import type { LedgerRepository, LedgerTransaction } from "../ledger/posting-service.js";

export type SqlValue = string | number | bigint | null | Uint8Array;
export interface SqlRunResult { readonly changes: number; readonly lastId?: number; }
export interface EncryptionSecretProvider {
  getOrCreateSecret(database: string): Promise<string>;
  /** Reconcile interrupted key rotation before any encrypted database connection is opened. */
  prepareForDatabaseOpen?(database: string): Promise<void>;
  /** Independently open and cipher-integrity-check the actual SQLCipher file with the Keystore key. */
  verifyDatabaseKey(database: string, secret: string): Promise<boolean>;
}

export interface AsyncSqliteDatabase {
  execute(sql: string): Promise<void>;
  run(sql: string, values?: readonly SqlValue[]): Promise<SqlRunResult>;
  query<T extends object>(sql: string, values?: readonly SqlValue[]): Promise<readonly T[]>;
  transaction<T>(work: (db: AsyncSqliteDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Capacitor SQLite 8.1.1 keeps its native connection registry in the
// SQLiteConnection instance. A fresh wrapper per database sends an empty
// connection list to checkConnectionsConsistency(), which closes every
// already-open native connection. Share one wrapper for this WebView process.
let sqliteConnectionPromise: Promise<SQLiteConnection> | undefined;
function getSQLiteConnectionManager(): Promise<SQLiteConnection> {
  if (!sqliteConnectionPromise) {
    sqliteConnectionPromise = import("@capacitor-community/sqlite")
      .then(({ CapacitorSQLite }) => new SQLiteConnection(CapacitorSQLite))
      .catch(error => {
        sqliteConnectionPromise = undefined;
        throw error;
      });
  }
  return sqliteConnectionPromise;
}

type PluginValue = string | number | null | Blob | ArrayBuffer;
function pluginValues(values: readonly SqlValue[] = []): PluginValue[] {
  return values.map(value => {
    if (typeof value === "bigint") {
      if (value < -9223372036854775808n || value > 9223372036854775807n) throw new Error("SQLite INTEGER binding exceeds the signed 64-bit range.");
      return value.toString();
    }
    return value instanceof Uint8Array ? value.slice().buffer as ArrayBuffer : value as PluginValue;
  });
}

/**
 * Asynchronous adapter for @capacitor-community/sqlite. One instance owns one
 * opened connection. Do not share it across independent app processes or workers.
 * All parameterized writes use the plugin's run() API; DDL/multi-statement SQL
 * uses execute(). Transactions use the plugin transaction methods, never SQL
 * BEGIN/COMMIT statements sent through the bridge.
 */
export class CapacitorSqliteDatabase implements AsyncSqliteDatabase {
  private transactionActive = false;
  private closed = false;

  private constructor(
    private readonly connection: SQLiteDBConnection,
    private readonly connectionManager?: SQLiteConnection
  ) {}

  /** Injection seam for deterministic bridge-contract tests; production uses open(). */
  static fromConnection(connection: SQLiteDBConnection, connectionManager?: SQLiteConnection): CapacitorSqliteDatabase {
    return new CapacitorSqliteDatabase(connection, connectionManager);
  }

  static async open(options: {
    database: string;
    encrypted: boolean;
    mode?: "encryption" | "secret" | "newsecret";
    encryptionSecretProvider?: EncryptionSecretProvider;
    version?: number;
    readonly?: boolean;
  }): Promise<CapacitorSqliteDatabase> {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(options.database)) throw new Error("Invalid MYFIN database name.");
    if (options.encrypted && !options.encryptionSecretProvider) {
      throw new Error("Every encrypted MYFIN database open requires the Android Keystore-backed key provider.");
    }
    if (options.encrypted && options.encryptionSecretProvider?.prepareForDatabaseOpen) {
      await options.encryptionSecretProvider.prepareForDatabaseOpen(options.database);
    }
    const sqlite = await getSQLiteConnectionManager();
    const consistent = (await sqlite.checkConnectionsConsistency()).result;
    const exists = (await sqlite.isConnection(options.database, options.readonly ?? false)).result;
    let verifiedDatabaseSecret: string | null = null;
    if (options.encrypted) {
      if (!(await sqlite.isInConfigEncryption()).result) throw new Error("Capacitor SQLite encryption is disabled in capacitor.config.");
      verifiedDatabaseSecret = await options.encryptionSecretProvider!.getOrCreateSecret(options.database);
      if (verifiedDatabaseSecret.length < 32) throw new Error("The Android Keystore provider returned an insufficient secret.");
      // NIWAY_SQLCIPHER_DATABASE_SCOPED_KEYS_V1: bind the Keystore key to this
      // native Database instance. Never mutate Capacitor SQLite's global secret.
      await (CapacitorSQLite as unknown as {
        setDatabaseEncryptionSecret(options: { database: string; passphrase: string }): Promise<void>;
      }).setDatabaseEncryptionSecret({ database: options.database, passphrase: verifiedDatabaseSecret });
    }
    const connection = consistent && exists
      ? await sqlite.retrieveConnection(options.database, options.readonly ?? false)
      : await sqlite.createConnection(options.database, options.encrypted, options.mode ?? (options.encrypted ? "secret" : "no-encryption"), options.version ?? 1, options.readonly ?? false);
    await connection.open();
    if (options.encrypted) {
      // The plugin's isDatabaseEncrypted() is a file-state heuristic based on
      // empty-key and plugin SharedPreferences-key probes. MYFIN uses a
      // per-database Android Keystore key, so the security boundary is an
      // independent SQLCipher open and cipher_integrity_check with that key.
      if (!verifiedDatabaseSecret || !(await options.encryptionSecretProvider!.verifyDatabaseKey(options.database, verifiedDatabaseSecret))) {
        await sqlite.closeConnection(options.database, options.readonly ?? false);
        throw new Error("Android Keystore key did not independently open and integrity-check the MYFIN SQLCipher database.");
      }
    }
    const adapter = new CapacitorSqliteDatabase(connection, sqlite);
    try {
      await adapter.execute("PRAGMA foreign_keys = ON");
      return adapter;
    } catch (error) {
      await sqlite.closeConnection(options.database, options.readonly ?? false).catch(() => undefined);
      throw error;
    }
  }

  async execute(sql: string): Promise<void> {
    this.assertOpen();
    const result = await this.connection.execute(sql, false);
    if ((result.changes?.changes ?? 0) < 0) throw new Error("Capacitor SQLite execute failed.");
  }

  async run(sql: string, values: readonly SqlValue[] = []): Promise<SqlRunResult> {
    this.assertOpen();
    const result = await this.connection.run(sql, pluginValues(values), false, "no");
    const changes = result.changes?.changes ?? 0;
    if (changes < 0) throw new Error("Capacitor SQLite run failed.");
    return { changes, ...(result.changes?.lastId === undefined ? {} : { lastId: result.changes.lastId }) };
  }

  async query<T extends object>(sql: string, values: readonly SqlValue[] = []): Promise<readonly T[]> {
    this.assertOpen();
    const result = await this.connection.query(sql, pluginValues(values));
    return (result.values ?? []) as T[];
  }

  async transaction<T>(work: (db: AsyncSqliteDatabase) => Promise<T>): Promise<T> {
    this.assertOpen();
    if (this.transactionActive) throw new Error("Nested MYFIN SQLite transactions are not supported.");
    this.transactionActive = true;
    await this.connection.beginTransaction();
    try {
      const result = await work(this);
      await this.connection.commitTransaction();
      return result;
    } catch (error) {
      try { await this.connection.rollbackTransaction(); } catch { /* preserve original failure */ }
      throw error;
    } finally {
      this.transactionActive = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.transactionActive) throw new Error("Cannot close MYFIN SQLite while a transaction is active.");
    if (this.connectionManager) {
      // Keep SQLiteConnection's instance-local registry in sync with native.
      await this.connectionManager.closeConnection(
        this.connection.getConnectionDBName(),
        this.connection.getConnectionReadOnly()
      );
    } else {
      await this.connection.close();
    }
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("MYFIN SQLite connection is closed.");
  }
}

export interface AsyncSqlMigration { readonly id: string; readonly sql: string; }
export interface AppliedAsyncMigration { readonly id: string; readonly checksum: string; }

async function sha256(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Returns true only after the outer trigger BEGIN/END pair is closed. */
function hasCompleteTrigger(sql: string): boolean {
  let depth = 0;
  let i = 0;
  while (i < sql.length) {
    const char = sql[i]!;
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      i++;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) { i += 2; continue; }
          i++;
          break;
        }
        if (sql[i] === "\\" && quote !== "'") i++;
        i++;
      }
      continue;
    }
    if (char === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (char === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i = Math.min(sql.length, i + 2);
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = i++;
      while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i]!)) i++;
      const token = sql.slice(start, i).toUpperCase();
      if (token === "BEGIN" || token === "CASE") depth++;
      else if (token === "END" && depth > 0) {
        depth--;
        if (depth === 0) {
          while (i < sql.length && /\s/.test(sql[i]!)) i++;
          if (sql[i] === ";") return true;
        }
      }
      continue;
    }
    i++;
  }
  return false;
}

/** Execute migration statements without splitting SQLite trigger bodies at internal semicolons. */
async function executeMigrationSql(tx: AsyncSqliteDatabase, sql: string): Promise<void> {
  const lines = sql.split(/\r?\n/);
  let ordinary = "";
  let trigger = "";
  let inTrigger = false;
  const flushOrdinary = async (): Promise<void> => {
    const statements = ordinary.split(";");
    ordinary = statements.pop() ?? "";
    for (const statement of statements) {
      if (statement.trim()) await tx.execute(statement.trim());
    }
  };
  for (const line of lines) {
    if (!inTrigger && /^\s*CREATE\s+TRIGGER\b/i.test(line)) {
      await flushOrdinary();
      inTrigger = true;
      trigger = line + "\n";
      if (hasCompleteTrigger(trigger)) {
        await tx.run(trigger.trim());
        trigger = "";
        inTrigger = false;
      }
      continue;
    }
    if (inTrigger) {
      trigger += line + "\n";
      if (hasCompleteTrigger(trigger)) {
        await tx.run(trigger.trim());
        trigger = "";
        inTrigger = false;
      }
    } else {
      // SQL line comments are not executable statements. Drop them before
      // semicolon buffering so comment text cannot be sent to SQLite.
      if (/^\s*--/.test(line)) continue;
      ordinary += line + "\n";
      await flushOrdinary();
    }
  }
  if (inTrigger) throw new Error("Unterminated SQLite trigger in migration.");
  if (ordinary.trim()) await tx.execute(ordinary.trim());
}

/** Applies immutable migrations using asynchronous plugin operations. */
export async function applyAsyncMigrations(db: AsyncSqliteDatabase, migrations: readonly AsyncSqlMigration[]): Promise<AppliedAsyncMigration[]> {
  await db.execute("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const ordered = [...migrations].sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set<string>();
  for (const migration of ordered) {
    if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/.test(migration.id) || seen.has(migration.id) || !migration.sql.trim()) {
      throw new Error("Invalid or duplicate migration: " + migration.id);
    }
    seen.add(migration.id);
    const checksum = await sha256(migration.sql);
    const existing = await db.query<{ checksum: string }>("SELECT checksum FROM schema_migrations WHERE id = ?", [migration.id]);
    if (existing.length) {
      if (existing[0]!.checksum !== checksum) throw new Error("Applied migration checksum mismatch: " + migration.id);
      continue;
    }
    await db.transaction(async tx => {
      await executeMigrationSql(tx, migration.sql);
      await tx.run("INSERT INTO schema_migrations(id, checksum, applied_at) VALUES(?,?,?)", [migration.id, checksum, new Date().toISOString()]);
    });
  }
  return [...await db.query<AppliedAsyncMigration>("SELECT id, checksum FROM schema_migrations ORDER BY id")];
}

interface EntryRow {
  id: string; entity_id: string; idempotency_key: string; effective_date: string; recorded_at: string;
  calendar_system: "ETHIOPIAN" | "GREGORIAN"; calendar_algorithm_version: string; source_reference: string;
  posted_at: string; content_hash: string; reverses_entry_id: string | null;
}
interface LineRow { account_id: string; currency: string; debit_minor: number | string; credit_minor: number | string; memo: string | null; }

async function mapPosted(db: AsyncSqliteDatabase, entry: EntryRow): Promise<PostedJournalEntry> {
  const lines = await db.query<LineRow>("SELECT account_id,currency,CAST(debit_minor AS TEXT) AS debit_minor,CAST(credit_minor AS TEXT) AS credit_minor,memo FROM journal_lines WHERE journal_entry_id=? ORDER BY id", [entry.id]);
  return Object.freeze({
    id: entry.id, entityId: entry.entity_id, idempotencyKey: entry.idempotency_key, effectiveDate: entry.effective_date,
    recordedAt: entry.recorded_at, calendarSystem: entry.calendar_system, calendarAlgorithmVersion: entry.calendar_algorithm_version,
    sourceReference: entry.source_reference,
    ...(entry.reverses_entry_id === null ? {} : { reversesEntryId: entry.reverses_entry_id }),
    lines: Object.freeze(lines.map(line => Object.freeze({
      accountId: line.account_id, currency: line.currency as PostedJournalEntry["lines"][number]["currency"],
      debitMinor: BigInt(line.debit_minor), creditMinor: BigInt(line.credit_minor),
      ...(line.memo === null ? {} : { memo: line.memo })
    }))),
    status: "posted", postedAt: entry.posted_at, contentHash: entry.content_hash
  });
}

/** Production ledger repository backed by the asynchronous Capacitor SQLite adapter. */
export class CapacitorLedgerRepository implements LedgerRepository {
  constructor(private readonly db: AsyncSqliteDatabase) {}

  transaction<T>(work: (tx: LedgerTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async connection => {
      const tx: LedgerTransaction = {
        findPostedByIdempotencyKey: async (entityId, key) => {
          const found = await connection.query<EntryRow>(
            "SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE entity_id=? AND idempotency_key=? AND status='posted'",
            [entityId, key]
          );
          return found[0] ? mapPosted(connection, found[0]) : null;
        },
        findPostedById: async entryId => {
          const found = await connection.query<EntryRow>(
            "SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE id=? AND status='posted'",
            [entryId]
          );
          return found[0] ? mapPosted(connection, found[0]) : null;
        },
        assertAccountsBelongToEntity: async (entityId, accountLines) => {
          for (const item of accountLines) {
            const found = await connection.query<{ id: string }>(
              "SELECT id FROM accounts WHERE id=? AND entity_id=? AND currency=? AND is_active=1",
              [item.accountId, entityId, item.currency]
            );
            if (!found.length) throw new Error("Account is missing, inactive, wrong entity, or wrong currency: " + item.accountId);
          }
        },
        persistFinanceCommandReceipt: async receipt => {
          const updated = await connection.run("UPDATE finance_commands SET status='posted',journal_entry_id=?,updated_at=?,last_error_code=NULL WHERE command_id=? AND entity_id=? AND idempotency_key=? AND payload_hash=? AND status='pending'",
            [receipt.journalEntryId, receipt.updatedAt, receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.payloadHash]);
          if (updated.changes === 1) return;
          const existing = await connection.query<{status:string;journal_entry_id:string|null;entity_id:string;idempotency_key:string;payload_hash:string}>(
            "SELECT status,journal_entry_id,entity_id,idempotency_key,payload_hash FROM finance_commands WHERE command_id=?", [receipt.commandId]);
          if (existing[0]) {
            const row = existing[0];
            if (row.status === "posted" && row.journal_entry_id === receipt.journalEntryId && row.entity_id === receipt.entityId && row.idempotency_key === receipt.idempotencyKey && row.payload_hash === receipt.payloadHash) return;
            throw new Error("Finance command receipt conflicts with the atomic journal posting.");
          }
          await connection.run("INSERT INTO finance_commands(command_id,entity_id,idempotency_key,command_type,payload_json,payload_hash,status,journal_entry_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'posted',?,?,?)",
            [receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.commandType, receipt.payloadJson, receipt.payloadHash, receipt.journalEntryId, receipt.createdAt, receipt.updatedAt]);
        },
        appendAccountingAuditEvent: async event => {
          const inserted = await connection.run("INSERT OR IGNORE INTO accounting_audit_events(event_id,entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json) VALUES(?,?,?,?,?,?,?)",
            [event.eventId, event.entityId, event.aggregateId, event.eventType, event.actorId, event.occurredAt, event.metadataJson]);
          if (inserted.changes === 1) return;
          const existing = await connection.query<{entity_id:string;aggregate_id:string;event_type:string;actor_id:string;occurred_at:string;metadata_json:string}>(
            "SELECT entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json FROM accounting_audit_events WHERE event_id=?", [event.eventId]);
          const row = existing[0];
          if (!row || row.entity_id !== event.entityId || row.aggregate_id !== event.aggregateId || row.event_type !== event.eventType || row.actor_id !== event.actorId || row.occurred_at !== event.occurredAt || row.metadata_json !== event.metadataJson) {
            throw new Error("Accounting audit event ID reused with different event content.");
          }
        },
        enqueueOutboxCommand: async command => {
          const payload = JSON.stringify(command.payload);
          const existing = await connection.query<{ command_id: string; aggregate_id: string; aggregate_version: number; command_type: string; payload_json: string }>(
            "SELECT command_id,aggregate_id,aggregate_version,command_type,payload_json FROM sync_outbox WHERE idempotency_key=?",
            [command.idempotencyKey]
          );
          if (existing[0]) {
            const row = existing[0];
            if (row.command_id !== command.commandId || row.aggregate_id !== command.aggregateId || row.aggregate_version !== command.aggregateVersion || row.command_type !== command.commandType || row.payload_json !== payload) throw new Error("Outbox idempotency key reused with a different command payload.");
            return "duplicate" as const;
          }
          await connection.run("INSERT INTO sync_outbox(command_id,idempotency_key,aggregate_id,aggregate_version,command_type,payload_json,created_at,status,attempts) VALUES(?,?,?,?,?,?,?,?,?)", [command.commandId, command.idempotencyKey, command.aggregateId, command.aggregateVersion, command.commandType, payload, command.createdAt, command.status, command.attempts]);
          return "inserted" as const;
        },
        insertPostedEntry: async entry => {
          await connection.run(
            "INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,reverses_entry_id,status,posted_at,content_hash) VALUES(?,?,?,?,?,?,?,?,?, 'draft',NULL,NULL)",
            [entry.id, entry.entityId, entry.idempotencyKey, entry.effectiveDate, entry.recordedAt, entry.calendarSystem, entry.calendarAlgorithmVersion, entry.sourceReference, entry.reversesEntryId ?? null]
          );
          for (const [index, line] of entry.lines.entries()) {
            await connection.run(
              "INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor,memo) VALUES(?,?,?,?,?,?,?,?)",
              [entry.id + ":" + index, entry.id, entry.entityId, line.accountId, line.currency, line.debitMinor, line.creditMinor, line.memo ?? null]
            );
          }
          const result = await connection.run(
            "UPDATE journal_entries SET status='posted',posted_at=?,content_hash=? WHERE id=? AND status='draft'",
            [entry.postedAt, entry.contentHash, entry.id]
          );
          if (result.changes !== 1) throw new Error("Journal posting did not update exactly one draft.");
        }
      };
      return work(tx);
    });
  }
}
