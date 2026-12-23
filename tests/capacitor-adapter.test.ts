import { describe, it, expect, vi } from "vitest";
import type { SQLiteConnection, SQLiteDBConnection } from "@capacitor-community/sqlite";
import { CapacitorSqliteDatabase, applyAsyncMigrations } from "../src/storage/capacitor.js";

function fakeConnection() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let active = false;
  let migrationChecksum: string | null = null;
  const connection = {
    execute: vi.fn(async (...args: unknown[]) => { calls.push({ method: "execute", args }); return { changes: { changes: 0 } }; }),
    run: vi.fn(async (...args: unknown[]) => {
      calls.push({ method: "run", args });
      if (String(args[0]).startsWith("INSERT INTO schema_migrations")) migrationChecksum = String((args[1] as unknown[])[1]);
      return { changes: { changes: 1, lastId: 9 } };
    }),
    query: vi.fn(async (...args: unknown[]) => {
      calls.push({ method: "query", args });
      const sql = String(args[0]);
      if (sql.startsWith("SELECT checksum FROM schema_migrations")) return { values: migrationChecksum ? [{ checksum: migrationChecksum }] : [] };
      if (sql.startsWith("SELECT id, checksum FROM schema_migrations")) return { values: migrationChecksum ? [{ id: "001_base.sql", checksum: migrationChecksum }] : [] };
      return { values: [{ id: "x" }] };
    }),
    beginTransaction: vi.fn(async () => { active = true; calls.push({ method: "begin", args: [] }); return { changes: { changes: 0 } }; }),
    commitTransaction: vi.fn(async () => { active = false; calls.push({ method: "commit", args: [] }); return { changes: { changes: 0 } }; }),
    rollbackTransaction: vi.fn(async () => { active = false; calls.push({ method: "rollback", args: [] }); return { changes: { changes: 0 } }; }),
    close: vi.fn(async () => { calls.push({ method: "close", args: [] }); }),
    getConnectionDBName: vi.fn(() => "fake_db"),
    getConnectionReadOnly: vi.fn(() => false),
    isTransactionActive: vi.fn(async () => ({ result: active }))
  };
  return { connection: connection as unknown as SQLiteDBConnection, calls, native: connection };
}

describe("Capacitor SQLite async adapter contract", () => {
  it("uses asynchronous plugin run/query APIs and safely serializes bigint bind values", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    await expect(db.run("INSERT INTO amounts(value) VALUES(?)", [1234567890123456789n])).resolves.toMatchObject({ changes: 1, lastId: 9 });
    expect(fake.native.run).toHaveBeenCalledWith("INSERT INTO amounts(value) VALUES(?)", ["1234567890123456789"], false, "no");
    await expect(db.query("SELECT id FROM sample")).resolves.toEqual([{ id: "x" }]);
  });

  it("commits successful transactions and rolls back failed transactions", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    await db.transaction(async tx => { await tx.run("UPDATE sample SET value=?", ["ok"]); });
    expect(fake.native.beginTransaction).toHaveBeenCalledTimes(1);
    expect(fake.native.commitTransaction).toHaveBeenCalledTimes(1);
    await expect(db.transaction(async () => { throw new Error("abort"); })).rejects.toThrow("abort");
    expect(fake.native.rollbackTransaction).toHaveBeenCalledTimes(1);
  });

  it("rejects nested transactions and use after close", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    await expect(db.transaction(async tx => tx.transaction(async () => undefined))).rejects.toThrow(/nested/i);
    await db.close();
    await expect(db.query("SELECT 1")).rejects.toThrow(/closed/i);
  });

  it("closes through the owning SQLiteConnection registry", async () => {
    const fake = fakeConnection();
    const manager = { closeConnection: vi.fn(async () => undefined) } as unknown as SQLiteConnection;
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection, manager);
    await db.close();
    expect(manager.closeConnection).toHaveBeenCalledWith("fake_db", false);
    expect(fake.native.close).not.toHaveBeenCalled();
  });

  it("executes complete SQLite trigger definitions through run without truncating CASE bodies", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    const sql = [
      "CREATE TABLE sample(id TEXT PRIMARY KEY);",
      "CREATE TRIGGER sample_guard BEFORE INSERT ON sample",
      "WHEN NEW.id IS NOT NULL",
      "BEGIN",
      "  SELECT CASE WHEN NEW.id = 'blocked' THEN RAISE(ABORT, 'blocked') END;",
      "END;"
    ].join("\n");
    await applyAsyncMigrations(db, [{ id: "001_trigger_test.sql", sql }]);
    const triggerCall = fake.calls.find(call => call.method === "run" && String(call.args[0]).includes("CREATE TRIGGER sample_guard"));
    expect(triggerCall).toBeDefined();
    expect(String(triggerCall?.args[0])).toContain("RAISE(ABORT, 'blocked') END;");
    expect(String(triggerCall?.args[0]).trimEnd().endsWith("END;")).toBe(true);
  });

  it("executes inline SQLite triggers with nested CASE terminators as one statement", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    const sql = [
      "CREATE TABLE sample(id TEXT PRIMARY KEY);",
      "CREATE TRIGGER sample_inline_guard BEFORE INSERT ON sample BEGIN SELECT CASE WHEN NEW.id = 'blocked' THEN RAISE(ABORT, 'END; is data, not syntax') END; END;",
      "CREATE TRIGGER sample_simple_guard BEFORE UPDATE ON sample BEGIN SELECT RAISE(ABORT, 'inline guard'); END;"
    ].join("\n");
    await applyAsyncMigrations(db, [{ id: "001_inline_trigger_test.sql", sql }]);
    const triggers = fake.calls.filter(call => call.method === "run" && String(call.args[0]).includes("CREATE TRIGGER"));
    expect(triggers).toHaveLength(2);
    expect(String(triggers[0]?.args[0])).toContain("RAISE(ABORT, 'END; is data, not syntax') END; END;");
    expect(String(triggers[1]?.args[0])).toContain("BEGIN SELECT RAISE(ABORT, 'inline guard'); END;");
  });

  it("applies migrations asynchronously and detects immutable migration drift", async () => {
    const fake = fakeConnection();
    const db = CapacitorSqliteDatabase.fromConnection(fake.connection);
    const migrations = [{ id: "001_base.sql", sql: "CREATE TABLE sample(id TEXT PRIMARY KEY);" }];
    await expect(applyAsyncMigrations(db, migrations)).resolves.toHaveLength(1);
    expect(fake.native.beginTransaction).toHaveBeenCalledTimes(1);
    expect(fake.native.commitTransaction).toHaveBeenCalledTimes(1);
    await expect(applyAsyncMigrations(db, [{ id: "001_base.sql", sql: "CREATE TABLE changed(id TEXT);" }])).rejects.toThrow(/checksum mismatch/i);
  });
});
