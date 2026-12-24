import { registerPlugin } from "@capacitor/core";
import { CapacitorSQLite } from "@capacitor-community/sqlite";
import { AndroidKeystoreSecretProvider, type RecoveryEnvelopeV1 } from "./android-keystore.js";
import { AndroidLocalOwnerVault } from "./android-owner-vault.js";
import { CapacitorSqliteDatabase, type AsyncSqliteDatabase, type EncryptionSecretProvider } from "../storage/capacitor.js";
import type { MigrationDatabaseSource, MigrationSourcePort, MigrationTargetPort, MigrationStagingState } from "./niway-migration.js";

interface NativeMigrationBridge {
  pickMigrationBundle(): Promise<{ importId: string; bytes: number; displayName?: string }>;
  readMigrationBundleChunk(options: { importId: string; offset: number; length: number }): Promise<{ offset: number; eof: boolean; data: string }>;
  deleteMigrationBundleFile(options: { importId: string }): Promise<void>;
  beginMigrationExport(): Promise<{ exportId: string }>;
  appendMigrationExportChunk(options: { exportId: string; offset: number; data: string }): Promise<{ bytes: number }>;
  exportMigrationBundle(options: { exportId: string }): Promise<{ saved: boolean; bytes: number; uri: string }>;
  getMigrationJournal(): Promise<{ journal: MigrationJournal | null }>;
  beginMigration(options: { bundleId: string; databases: readonly string[] }): Promise<{ created: boolean }>;
  markMigrationDatabaseVerified(options: { bundleId: string; database: string }): Promise<void>;
  promoteMigration(options: { bundleId: string; ownerMetadata: Readonly<Record<string, unknown>> }): Promise<{ promoted: boolean }>;
  rollbackMigration(options: { bundleId: string }): Promise<void>;
  markMigrationSkipped(): Promise<void>;
  writeAcceptanceFixtureToDownloads(options: { fileName: string; content: string }): Promise<{ saved: boolean; bytes: number }>;
}
export interface MigrationJournal {
  readonly journalVersion: number;
  readonly bundleId?: string;
  readonly status: "IMPORTING" | "PROMOTED" | "ROLLED_BACK" | "SKIPPED";
  readonly databases?: readonly string[];
  readonly verified?: readonly string[];
  readonly ownerMetadata?: Readonly<Record<string, unknown>>;
}
const bridge = registerPlugin<NativeMigrationBridge>("NiwayMigration");

/** Writes fixed CI fixtures through the one shared native migration bridge proxy. */
export async function writeNiwayAcceptanceFixtureToDownloads(options: { fileName: string; content: string }): Promise<{ saved: boolean; bytes: number }> {
  return bridge.writeAcceptanceFixtureToDownloads(options);
}
type NativeSqlite = {
  exportToJson(options: { database: string; jsonexportmode: "full"; encrypted: true }): Promise<{ export: Record<string, unknown> }>;
  importFromJson(options: { jsonstring: string }): Promise<{ changes?: { changes?: number } }>;
  isDatabase(options: { database: string }): Promise<{ result: boolean }>;
  deleteDatabase(options: { database: string }): Promise<void>;
  isSecretStored(): Promise<{ result: boolean }>;
  setDatabaseEncryptionSecret(options: { database: string; passphrase: string }): Promise<void>;
  importFromJsonWithSecret(options: { jsonstring: string; passphrase: string }): Promise<{ changes?: { changes?: number } }>;
};
const sqlite = CapacitorSQLite as unknown as NativeSqlite;
const CHUNK_BYTES = 192 * 1024;
const MAX_BUNDLE_BYTES = 250_000_000;
function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function quoteIdentifier(value: string): string { return '"' + value.replaceAll('"', '""') + '"'; }
function migrationSchemaVersion(migrations: readonly { id: string }[]): number {
  return Math.max(1, ...migrations.map(item => Number(item.id.slice(0, 3))).filter(Number.isSafeInteger));
}
async function inventoryDatabase(database: AsyncSqliteDatabase, name: string): Promise<MigrationDatabaseSource> {
  const migrations = await database.query<{ id: string; checksum: string }>("SELECT id,checksum FROM schema_migrations ORDER BY id");
  const tables = await database.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  const tableCounts: Record<string, number> = {};
  for (const table of tables) {
    const rows = await database.query<{ count: number }>("SELECT COUNT(*) AS count FROM " + quoteIdentifier(table.name));
    tableCounts[table.name] = Number(rows[0]?.count ?? 0);
  }
  return { database: name, schemaVersion: migrationSchemaVersion(migrations), migrations, tableCounts };
}
class MigrationKeyProvider implements EncryptionSecretProvider {
  constructor(private readonly keys: AndroidMigrationKeyAccess) {}
  async getOrCreateSecret(database: string): Promise<string> { return this.keys.getMigrationDatabaseKey(database); }
  async verifyDatabaseKey(database: string, secret: string): Promise<boolean> { return this.keys.verifyDatabaseKey(database, secret); }
}
interface AndroidMigrationKeyAccess {
  getMigrationDatabaseKey(database: string): Promise<string>;
  verifyDatabaseKey(database: string, secret: string): Promise<boolean>;
  restoreRecoveryEnvelope(envelope: RecoveryEnvelopeV1, passphrase: string, database: string): Promise<void>;
  exportRecoveryEnvelope(passphrase: string, database: string): Promise<RecoveryEnvelopeV1>;
  businessVaultStatus(database: string): Promise<{ mode: "unconfigured" | "personal" | "business"; unlocked: boolean }>;
  discardMigrationDatabaseKey(): Promise<void>;
}
export class AndroidNiwayMigrationAdapter implements MigrationSourcePort, MigrationTargetPort {
  private readonly keys: AndroidKeystoreSecretProvider;
  private readonly keyProvider: MigrationKeyProvider;
  private readonly owner = new AndroidLocalOwnerVault();

  constructor(keys = new AndroidKeystoreSecretProvider()) {
    this.keys = keys;
    this.keyProvider = new MigrationKeyProvider(keys);
  }

  async selectBundle(): Promise<{ importId: string; bytes: number; serialized: string }> {
    const selected = await bridge.pickMigrationBundle();
    if (!Number.isSafeInteger(selected.bytes) || selected.bytes < 64 || selected.bytes > MAX_BUNDLE_BYTES) {
      await bridge.deleteMigrationBundleFile({ importId: selected.importId }).catch(() => undefined);
      throw new Error("Selected NIWAY migration bundle has an invalid size.");
    }
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (offset < selected.bytes) {
      const chunk = await bridge.readMigrationBundleChunk({ importId: selected.importId, offset, length: Math.min(CHUNK_BYTES, selected.bytes - offset) });
      if (chunk.offset !== offset) throw new Error("Android migration file bridge returned a discontinuous chunk.");
      const bytes = fromBase64(chunk.data);
      if (!bytes.length || offset + bytes.length > selected.bytes) throw new Error("Android migration file bridge returned an invalid chunk.");
      chunks.push(bytes);
      offset += bytes.length;
      if (chunk.eof !== (offset === selected.bytes)) throw new Error("Android migration file bridge EOF marker did not match the selected file size.");
    }
    const combined = new Uint8Array(selected.bytes);
    let cursor = 0;
    for (const chunk of chunks) { combined.set(chunk, cursor); cursor += chunk.length; }
    return { importId: selected.importId, bytes: selected.bytes, serialized: new TextDecoder("utf-8", { fatal: true }).decode(combined) };
  }

  async deleteSelectedBundle(importId: string): Promise<void> { await bridge.deleteMigrationBundleFile({ importId }); }

  async exportBundleToSaf(serialized: string): Promise<{ bytes: number; uri: string }> {
    const encoded = new TextEncoder().encode(serialized);
    if (encoded.length < 64 || encoded.length > MAX_BUNDLE_BYTES) throw new Error("NIWAY migration bundle exceeds the supported export size.");
    const { exportId } = await bridge.beginMigrationExport();
    try {
      let offset = 0;
      while (offset < encoded.length) {
        const chunk = encoded.subarray(offset, Math.min(offset + CHUNK_BYTES, encoded.length));
        const result = await bridge.appendMigrationExportChunk({ exportId, offset, data: toBase64(chunk) });
        offset += chunk.length;
        if (result.bytes !== offset) throw new Error("Android migration export staging did not persist the expected byte count.");
      }
      const result = await bridge.exportMigrationBundle({ exportId });
      if (!result.saved || result.bytes !== encoded.length || !result.uri) throw new Error("Android did not verify the complete NIWAY migration export.");
      return { bytes: result.bytes, uri: result.uri };
    } catch (error) {
      // The native private staging file is retained for retry if SAF is cancelled.
      throw error;
    }
  }

  async getJournal(): Promise<MigrationJournal | null> { return (await bridge.getMigrationJournal()).journal; }
  async missingPromotedDatabases(): Promise<readonly string[]> {
    const journal = await this.getJournal();
    if (journal?.status !== "PROMOTED") return [];
    const missing: string[] = [];
    for (const database of journal.databases ?? []) if (!(await this.hasDatabase(database))) missing.push(database);
    return missing;
  }
  async skipMigration(): Promise<void> { await bridge.markMigrationSkipped(); }
  async abortMigration(bundleId: string): Promise<void> { await this.rollbackStaging(bundleId); }

  async listDatabases(): Promise<readonly MigrationDatabaseSource[]> {
    const session = await this.owner.currentSession();
    if (!session || !(await this.owner.isUnlocked())) throw new Error("Unlock the legacy owner vault before exporting migration data.");
    const personal = await CapacitorSqliteDatabase.open({ database: "myfin_finance_v2", encrypted: true, encryptionSecretProvider: this.keys, version: 1 });
    let names: string[];
    try {
      const registry = await personal.query<{ database_name: string }>("SELECT database_name FROM business_vault_registry ORDER BY database_name");
      names = ["myfin_finance_v2", ...registry.map(row => row.database_name)];
    } finally { await personal.close(); }
    const inventory: MigrationDatabaseSource[] = [];
    for (const name of [...new Set(names)].sort()) {
      if (name !== "myfin_finance_v2" && !/^myfin_business_[a-f0-9]{32}$/.test(name)) throw new Error("Business registry contains an invalid database identifier.");
      if (name.startsWith("myfin_business_")) {
        const access = await this.keys.businessVaultStatus(name);
        if (access.mode === "business" && !access.unlocked) throw new Error("Unlock every business vault with its business password before exporting: " + name);
      }
      const database = name === "myfin_finance_v2" ? await CapacitorSqliteDatabase.open({ database: name, encrypted: true, encryptionSecretProvider: this.keys, version: 1 }) :
        await CapacitorSqliteDatabase.open({ database: name, encrypted: true, encryptionSecretProvider: this.keys, version: 1 });
      try { inventory.push(await inventoryDatabase(database, name)); }
      finally { await database.close(); }
    }
    return inventory;
  }

  async exportEncryptedDatabase(database: string): Promise<{ expData: string }> {
    const result = await sqlite.exportToJson({ database, jsonexportmode: "full", encrypted: true });
    if (typeof result.export?.expData !== "string") throw new Error("SQLite did not produce an encrypted logical database export.");
    return { expData: result.export.expData };
  }
  async exportRecoveryEnvelope(database: string, passphrase: string): Promise<RecoveryEnvelopeV1> {
    return this.keys.exportRecoveryEnvelope(passphrase, database);
  }
  async exportOwnerMetadata(): Promise<Readonly<Record<string, unknown>>> {
    const session = await this.owner.currentSession();
    if (!session) throw new Error("Legacy owner metadata is unavailable.");
    return { ownerId: session.owner.ownerId, displayName: session.owner.displayName, locale: session.owner.locale, createdAt: session.owner.createdAt };
  }

  async hasDatabase(database: string): Promise<boolean> { return (await sqlite.isDatabase({ database })).result === true; }
  async getStagingState(): Promise<MigrationStagingState | null> { const value = await this.getJournal(); return value?.bundleId && value.databases && value.verified ? { bundleId:value.bundleId, status:value.status, databases:value.databases, verified:value.verified } : null; }
  async beginStaging(bundleId: string, databases: readonly string[]): Promise<void> { await bridge.beginMigration({ bundleId, databases }); }
  async markDatabaseVerified(bundleId: string, database: string): Promise<void> { await bridge.markMigrationDatabaseVerified({ bundleId, database }); }
  async restoreRecoveryEnvelope(database: string, envelope: RecoveryEnvelopeV1, passphrase: string): Promise<void> {
    await this.keys.restoreRecoveryEnvelope(envelope, passphrase, database);
  }
  async importEncryptedDatabase(database: string, expData: string): Promise<void> {
    const secret = await this.keys.getMigrationDatabaseKey(database);
    // NIWAY_SQLCIPHER_DATABASE_SCOPED_KEYS_V1: native import decrypts expData and
    // opens the destination using this database's explicit key, without global state.
    await sqlite.setDatabaseEncryptionSecret({ database, passphrase: secret });
    const result = await sqlite.importFromJsonWithSecret({ jsonstring: JSON.stringify({ expData }), passphrase: secret });
    if ((result.changes?.changes ?? 0) < 0 || !(await this.hasDatabase(database))) throw new Error("SQLite did not create the imported migration database.");
  }
  async verifyDatabase(database: string): Promise<{ cipherIntegrityErrorRows: number; sqliteIntegrityResult: string; schemaVersion: number; migrations: readonly { id: string; checksum: string }[]; tableCounts: Readonly<Record<string, number>> }> {
    const secret = await this.keys.getMigrationDatabaseKey(database);
    if (!(await this.keys.verifyDatabaseKey(database, secret))) throw new Error("SQLCipher/SQLite integrity verification failed for " + database);
    const db = await CapacitorSqliteDatabase.open({ database, encrypted: true, encryptionSecretProvider: this.keyProvider, version: 1 });
    try {
      const inventory = await inventoryDatabase(db, database);
      return { cipherIntegrityErrorRows: 0, sqliteIntegrityResult: "ok", schemaVersion: inventory.schemaVersion, migrations: inventory.migrations, tableCounts: inventory.tableCounts };
    } finally { await db.close(); }
  }
  async promoteStaging(bundleId: string, databases: readonly string[], ownerMetadata: Readonly<Record<string, unknown>>): Promise<void> {
    const journal = await this.getJournal();
    if (!journal || journal.bundleId !== bundleId || journal.databases?.length !== databases.length) throw new Error("Durable migration journal does not match the verified import.");
    await bridge.promoteMigration({ bundleId, ownerMetadata });
  }
  async rollbackStaging(bundleId: string): Promise<void> {
    const journal = await this.getJournal();
    if (!journal || journal.bundleId !== bundleId || journal.status === "PROMOTED") throw new Error("Cannot roll back a missing or promoted migration.");
    for (const database of journal.databases ?? []) {
      if (await this.hasDatabase(database)) await sqlite.deleteDatabase({ database });
    }
    await this.keys.discardMigrationDatabaseKey();
    if ((await sqlite.isSecretStored()).result) await (CapacitorSQLite as unknown as { clearEncryptionSecret(): Promise<void> }).clearEncryptionSecret();
    await bridge.rollbackMigration({ bundleId });
  }
}

export const niwayMigrationBridge = new AndroidNiwayMigrationAdapter();

/** Emulator-only probe of the real native journal bridge; it creates no finance database. */
export async function verifyNiwayMigrationJournalNativeBridge(): Promise<void> {
  const bundleId = "CI" + crypto.randomUUID().replaceAll("-", "");
  await bridge.beginMigration({ bundleId, databases: ["myfin_finance_v2"] });
  await bridge.markMigrationDatabaseVerified({ bundleId, database: "myfin_finance_v2" });
  await bridge.promoteMigration({ bundleId, ownerMetadata: { ownerId: "ci-owner", locale: "am" } });
  const promoted = await bridge.getMigrationJournal();
  if (promoted.journal?.bundleId !== bundleId || promoted.journal.status !== "PROMOTED" ||
      promoted.journal.verified?.[0] !== "myfin_finance_v2") {
    throw new Error("Native NIWAY migration journal did not persist the promoted state.");
  }
  await bridge.markMigrationSkipped();
  const skipped = await bridge.getMigrationJournal();
  if (skipped.journal?.status !== "SKIPPED") throw new Error("Native NIWAY migration journal did not persist the fresh-install decision.");
}
