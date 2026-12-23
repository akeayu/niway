import type { RecoveryEnvelopeV1 } from "./android-keystore.js";

export const NIWAY_BUNDLE_MAGIC = "NIWAY-MIGRATION-BUNDLE" as const;
export const NIWAY_BUNDLE_VERSION = 2 as const;
const KDF = "PBKDF2-HMAC-SHA256" as const;
const CIPHER = "AES-256-GCM" as const;
const ITERATIONS = 600_000;
const MAX_BUNDLE_BYTES = 250_000_000;
const PERSONAL_DB = "myfin_finance_v2";
const BUSINESS_DB = /^myfin_business_[a-f0-9]{32}$/;

export interface MigrationDatabaseSource {
  readonly database: string;
  readonly schemaVersion: number;
  readonly migrations: readonly { readonly id: string; readonly checksum: string }[];
  readonly tableCounts: Readonly<Record<string, number>>;
}
export interface MigrationSourcePort {
  listDatabases(): Promise<readonly MigrationDatabaseSource[]>;
  exportEncryptedDatabase(database: string): Promise<{ readonly expData: string }>;
  exportRecoveryEnvelope(database: string, passphrase: string): Promise<RecoveryEnvelopeV1>;
  exportOwnerMetadata(): Promise<Readonly<Record<string, unknown>>>;
}
export interface MigrationStagingState {
  readonly bundleId: string;
  readonly status: "IMPORTING" | "PROMOTED" | "ROLLED_BACK" | "SKIPPED";
  readonly databases: readonly string[];
  readonly verified: readonly string[];
}
export interface MigrationTargetPort {
  hasDatabase(database: string): Promise<boolean>;
  getStagingState(): Promise<MigrationStagingState | null>;
  beginStaging(bundleId: string, databases: readonly string[]): Promise<void>;
  markDatabaseVerified(bundleId: string, database: string): Promise<void>;
  restoreRecoveryEnvelope(database: string, envelope: RecoveryEnvelopeV1, passphrase: string): Promise<void>;
  importEncryptedDatabase(database: string, expData: string): Promise<void>;
  verifyDatabase(database: string): Promise<{ readonly cipherIntegrityErrorRows: number; readonly sqliteIntegrityResult: string; readonly schemaVersion: number; readonly migrations: readonly { readonly id: string; readonly checksum: string }[]; readonly tableCounts: Readonly<Record<string, number>> }>;
  promoteStaging(bundleId: string, databases: readonly string[], ownerMetadata: Readonly<Record<string, unknown>>): Promise<void>;
  rollbackStaging(bundleId: string): Promise<void>;
}
export interface NiwayMigrationBundleV2 {
  readonly magic: typeof NIWAY_BUNDLE_MAGIC;
  readonly version: typeof NIWAY_BUNDLE_VERSION;
  readonly sourceApplicationId: "com.myfin.app";
  readonly targetApplicationId: "com.niway.app";
  readonly bundleId: string;
  readonly createdAt: string;
  readonly kdf: typeof KDF;
  readonly iterations: typeof ITERATIONS;
  readonly cipher: typeof CIPHER;
  readonly salt: string;
  readonly nonce: string;
  readonly ciphertext: string;
}
interface DatabaseEntry extends MigrationDatabaseSource {
  readonly recovery: RecoveryEnvelopeV1;
  readonly expData: string;
}
interface BundlePayload {
  readonly bundleId: string;
  readonly sourceApplicationId: "com.myfin.app";
  readonly targetApplicationId: "com.niway.app";
  readonly databases: readonly DatabaseEntry[];
  readonly ownerMetadata: Readonly<Record<string, unknown>>;
}
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error("Malformed base64 field.");
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function buffer(bytes: Uint8Array): ArrayBuffer { return bytes.slice().buffer as ArrayBuffer; }
function validDatabase(name: string): boolean { return name === PERSONAL_DB || BUSINESS_DB.test(name); }
function validateInventory(items: readonly MigrationDatabaseSource[]): void {
  if (!items.length || items.length > 101) throw new Error("Migration must contain 1 to 101 databases.");
  const names = new Set<string>();
  for (const item of items) {
    if (!validDatabase(item.database) || names.has(item.database)) throw new Error("Invalid or duplicate database in migration inventory.");
    names.add(item.database);
    if (!Number.isSafeInteger(item.schemaVersion) || item.schemaVersion < 1) throw new Error("Invalid database schema version.");
    if (!Array.isArray(item.migrations) || item.migrations.length > 1000) throw new Error("Invalid migration history.");
    const migrationIds = new Set<string>();
    for (const migration of item.migrations) {
      if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/.test(migration.id) || !/^[a-f0-9]{64}$/.test(migration.checksum) || migrationIds.has(migration.id)) throw new Error("Invalid migration checksum inventory.");
      migrationIds.add(migration.id);
    }
    if (!item.tableCounts || typeof item.tableCounts !== "object" || Array.isArray(item.tableCounts)) throw new Error("Invalid table-count inventory.");
    for (const [table, count] of Object.entries(item.tableCounts)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(table) || !Number.isSafeInteger(count) || count < 0) throw new Error("Invalid table count inventory.");
    }
  }
  if (!names.has(PERSONAL_DB)) throw new Error("Migration bundle is missing the personal database.");
}
async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buffer(salt), iterations: ITERATIONS }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
function requirePassphrase(value: string): void {
  if (value.length < 12 || value.length > 1024) throw new Error("Migration passphrase must contain 12 to 1024 characters.");
}
function safeOwnerMetadata(input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const allowed = ["ownerId", "displayName", "locale", "calendarSystem", "calendarAlgorithmVersion", "createdAt"] as const;
  const output: Record<string, unknown> = {};
  for (const key of allowed) {
    const value = input[key];
    if (typeof value === "string" && value.length <= 256) output[key] = value;
  }
  return Object.freeze(output);
}
function aad(bundleId: string, createdAt: string): Uint8Array {
  return encoder.encode(NIWAY_BUNDLE_MAGIC + ":2:" + bundleId + ":" + createdAt + ":com.myfin.app:com.niway.app");
}
function validateRecoveryEnvelope(envelope: RecoveryEnvelopeV1): void {
  if (!envelope || envelope.version !== 1 || envelope.kdf !== KDF || envelope.iterations !== ITERATIONS) throw new Error("Unsupported database recovery envelope.");
  if (base64ToBytes(envelope.salt).length !== 16 || base64ToBytes(envelope.iv).length !== 12 ||
    base64ToBytes(envelope.ciphertext).length !== 48) throw new Error("Invalid database recovery-envelope cryptographic field lengths.");
}
function validateDatabasePayload(item: DatabaseEntry): void {
  validateRecoveryEnvelope(item.recovery);
  if (typeof item.expData !== "string" || base64ToBytes(item.expData.replace(/\s/g, "")).length < 32) {
    throw new Error("Invalid encrypted database payload for " + item.database);
  }
}
function assertDatabaseInventory(expected: DatabaseEntry, actual: {
  readonly cipherIntegrityErrorRows: number;
  readonly sqliteIntegrityResult: string;
  readonly schemaVersion: number;
  readonly migrations: readonly { readonly id: string; readonly checksum: string }[];
  readonly tableCounts: Readonly<Record<string, number>>;
}): void {
  const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
  if (actual.cipherIntegrityErrorRows !== 0 || actual.sqliteIntegrityResult !== "ok" ||
    actual.schemaVersion !== expected.schemaVersion ||
    stable(actual.migrations) !== stable(expected.migrations) ||
    stable(actual.tableCounts) !== stable(expected.tableCounts)) {
    throw new Error("Restored database failed integrity or inventory verification: " + expected.database);
  }
}
export class NiwayMigrationService {
  constructor(
    private readonly source?: MigrationSourcePort,
    private readonly target?: MigrationTargetPort,
    private readonly afterDatabaseRestored?: (database: string) => Promise<void>
  ) {}

  async exportBundle(passphrase: string): Promise<string> {
    if (!this.source) throw new Error("Migration export is unavailable in this application context.");
    requirePassphrase(passphrase);
    const inventory = await this.source.listDatabases();
    validateInventory(inventory);
    const databases: DatabaseEntry[] = [];
    for (const item of [...inventory].sort((a, b) => a.database.localeCompare(b.database))) {
      const [exported, recovery] = await Promise.all([
        this.source.exportEncryptedDatabase(item.database),
        this.source.exportRecoveryEnvelope(item.database, passphrase)
      ]);
      if (!exported.expData || base64ToBytes(exported.expData.replace(/\s/g, "")).length < 32) throw new Error("Encrypted SQLite export is missing or invalid.");
      validateRecoveryEnvelope(recovery);
      databases.push({ ...item, recovery, expData: exported.expData });
    }
    const bundleId = bytesToBase64(crypto.getRandomValues(new Uint8Array(18)));
    const createdAt = new Date().toISOString();
    const payload: BundlePayload = {
      bundleId, sourceApplicationId: "com.myfin.app", targetApplicationId: "com.niway.app",
      databases, ownerMetadata: safeOwnerMetadata(await this.source.exportOwnerMetadata())
    };
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(nonce), additionalData: buffer(aad(bundleId, createdAt)) }, key, encoder.encode(JSON.stringify(payload)));
    const result: NiwayMigrationBundleV2 = {
      magic: NIWAY_BUNDLE_MAGIC, version: NIWAY_BUNDLE_VERSION,
      sourceApplicationId: "com.myfin.app", targetApplicationId: "com.niway.app", bundleId, createdAt,
      kdf: KDF, iterations: ITERATIONS, cipher: CIPHER,
      salt: bytesToBase64(salt), nonce: bytesToBase64(nonce), ciphertext: bytesToBase64(new Uint8Array(ciphertext))
    };
    return JSON.stringify(result);
  }

  async importLegacyV1Backup(serialized: string, passphrase: string): Promise<{ readonly restoredDatabases: readonly string[] }> {
    if (!this.target) throw new Error("Migration import is unavailable in this application context.");
    requirePassphrase(passphrase);
    if (serialized.length > 100_000_000) throw new Error("MYFIN V1 backup exceeds the supported import size.");
    let backup: { magic: string; version: number; kdf: string; iterations: number; cipher: string; salt: string; iv: string; ciphertext: string };
    try { backup = JSON.parse(serialized); }
    catch { throw new Error("MYFIN V1 backup is not valid JSON."); }
    if (backup.magic !== "MYFIN-ENCRYPTED-BACKUP" || backup.version !== 1 ||
      backup.kdf !== KDF || backup.iterations !== ITERATIONS || backup.cipher !== CIPHER) {
      throw new Error("Unsupported legacy MYFIN V1 backup format.");
    }
    const salt = base64ToBytes(backup.salt), iv = base64ToBytes(backup.iv), ciphertext = base64ToBytes(backup.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new Error("MYFIN V1 backup cryptographic field lengths are invalid.");
    const key = await deriveKey(passphrase, salt);
    let clear: ArrayBuffer;
    try { clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(iv) }, key, buffer(ciphertext)); }
    catch { throw new Error("MYFIN V1 backup authentication failed; verify the passphrase and file integrity."); }
    let payload: {
      magic: string; version: number; database: string; createdAt: string;
      recovery: RecoveryEnvelopeV1; sqliteExport: Record<string, unknown>;
    };
    try { payload = JSON.parse(decoder.decode(clear)); }
    catch { throw new Error("MYFIN V1 backup payload is malformed."); }
    if (payload.magic !== "MYFIN-ENCRYPTED-BACKUP" || payload.version !== 1 ||
      payload.database !== PERSONAL_DB || !Number.isFinite(Date.parse(payload.createdAt)) ||
      typeof payload.sqliteExport?.expData !== "string" ||
      base64ToBytes(payload.sqliteExport.expData.replace(/\s/g, "")).length < 32) {
      throw new Error("MYFIN V1 backup payload is invalid or is not the personal finance database. Use a V2 bundle for all business workspaces.");
    }
    validateRecoveryEnvelope(payload.recovery);
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(serialized));
    const bundleId = "V1" + bytesToBase64(new Uint8Array(digest)).replace(/=+$/g, "").slice(0, 42);
    const names = [PERSONAL_DB];
    const staging = await this.target.getStagingState();
    const promotedSameBundle = staging?.status === "PROMOTED" && staging.bundleId === bundleId;
    if (promotedSameBundle && await this.target.hasDatabase(PERSONAL_DB)) {
      const existing = await this.target.verifyDatabase(PERSONAL_DB);
      if (existing.cipherIntegrityErrorRows === 0 && existing.sqliteIntegrityResult === "ok" &&
          existing.schemaVersion >= 1 && existing.migrations.length >= 1) return { restoredDatabases: names };
    }
    if (staging?.status === "IMPORTING" && (staging.bundleId !== bundleId || JSON.stringify([...staging.databases].sort()) !== JSON.stringify(names))) {
      throw new Error("A different NIWAY migration is already staged. Resume or explicitly abort it first.");
    }
    if (staging?.status !== "IMPORTING") {
      if (!promotedSameBundle && await this.target.hasDatabase(PERSONAL_DB)) throw new Error("Restore refused: the NIWAY personal database already exists.");
      await this.target.beginStaging(bundleId, names);
    }
    if (await this.target.hasDatabase(PERSONAL_DB)) {
      const existing = await this.target.verifyDatabase(PERSONAL_DB);
      if (existing.cipherIntegrityErrorRows !== 0 || existing.sqliteIntegrityResult !== "ok" ||
        existing.schemaVersion < 1 || existing.migrations.length < 1) {
        throw new Error("The interrupted V1 personal database failed SQLCipher, SQLite, or schema verification.");
      }
      await this.target.markDatabaseVerified(bundleId, PERSONAL_DB);
    } else {
      await this.target.restoreRecoveryEnvelope(PERSONAL_DB, payload.recovery, passphrase);
      await this.target.importEncryptedDatabase(PERSONAL_DB, payload.sqliteExport.expData as string);
      const verified = await this.target.verifyDatabase(PERSONAL_DB);
      if (verified.cipherIntegrityErrorRows !== 0 || verified.sqliteIntegrityResult !== "ok" ||
        verified.schemaVersion < 1 || verified.migrations.length < 1) {
        throw new Error("Restored V1 personal database failed SQLCipher, SQLite, or schema verification.");
      }
      await this.target.markDatabaseVerified(bundleId, PERSONAL_DB);
    }
    await this.target.promoteStaging(bundleId, names, { migrationFormat: "V1" });
    return { restoredDatabases: names };
  }

  async importBundle(serialized: string, passphrase: string): Promise<{ readonly restoredDatabases: readonly string[] }> {
    if (!this.target) throw new Error("Migration import is unavailable in this application context.");
    requirePassphrase(passphrase);
    if (serialized.length > MAX_BUNDLE_BYTES) throw new Error("Migration bundle exceeds the supported import size.");
    let bundle: NiwayMigrationBundleV2;
    try { bundle = JSON.parse(serialized) as NiwayMigrationBundleV2; }
    catch { throw new Error("Migration bundle is not valid JSON."); }
    if (bundle.magic !== NIWAY_BUNDLE_MAGIC || bundle.version !== NIWAY_BUNDLE_VERSION ||
      bundle.sourceApplicationId !== "com.myfin.app" || bundle.targetApplicationId !== "com.niway.app" ||
      typeof bundle.bundleId !== "string" || bundle.bundleId.length < 16 ||
      typeof bundle.createdAt !== "string" || !Number.isFinite(Date.parse(bundle.createdAt)) ||
      bundle.kdf !== KDF || bundle.iterations !== ITERATIONS || bundle.cipher !== CIPHER) {
      throw new Error("Unsupported NIWAY migration bundle format.");
    }
    const salt = base64ToBytes(bundle.salt), nonce = base64ToBytes(bundle.nonce), ciphertext = base64ToBytes(bundle.ciphertext);
    if (salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 16) throw new Error("Migration cryptographic field lengths are invalid.");
    const key = await deriveKey(passphrase, salt);
    let clear: ArrayBuffer;
    try { clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(nonce), additionalData: buffer(aad(bundle.bundleId, bundle.createdAt)) }, key, buffer(ciphertext)); }
    catch { throw new Error("Migration authentication failed; verify the passphrase and bundle integrity."); }
    let payload: BundlePayload;
    try { payload = JSON.parse(decoder.decode(clear)) as BundlePayload; }
    catch { throw new Error("Migration payload is malformed."); }
    if (!payload || payload.bundleId !== bundle.bundleId || payload.sourceApplicationId !== "com.myfin.app" ||
      payload.targetApplicationId !== "com.niway.app" || !Array.isArray(payload.databases)) throw new Error("Migration payload validation failed.");
    validateInventory(payload.databases);
    for (const item of payload.databases) validateDatabasePayload(item);
    if (!payload.ownerMetadata || typeof payload.ownerMetadata !== "object" || Array.isArray(payload.ownerMetadata)) throw new Error("Invalid non-secret owner metadata.");
    const names = payload.databases.map(item => item.database).sort();
    const staging = await this.target.getStagingState();
    const promotedSameBundle = staging?.status === "PROMOTED" && staging.bundleId === bundle.bundleId;
    if (promotedSameBundle) {
      let allPresentAndValid = true;
      for (const item of payload.databases) {
        if (!(await this.target.hasDatabase(item.database))) { allPresentAndValid = false; break; }
        try { assertDatabaseInventory(item, await this.target.verifyDatabase(item.database)); }
        catch { allPresentAndValid = false; break; }
      }
      if (allPresentAndValid) return { restoredDatabases: names };
    }
    if (staging?.status === "IMPORTING" &&
      (staging.bundleId !== bundle.bundleId ||
       JSON.stringify([...staging.databases].sort()) !== JSON.stringify(names))) {
      throw new Error("A different NIWAY migration is already staged. Resume or explicitly abort it first.");
    }
    if (staging?.status !== "IMPORTING") {
      if (!promotedSameBundle) {
        for (const name of names) {
          if (await this.target.hasDatabase(name)) throw new Error("Restore refused: target database already exists: " + name);
        }
      }
      await this.target.beginStaging(bundle.bundleId, names);
    }
    for (const item of payload.databases) {
      // A process may stop after SQLite created a database but before the
      // durable journal checkpoint. Re-verify that database against the
      // authenticated bundle inventory before marking it complete.
      if (await this.target.hasDatabase(item.database)) {
        const existing = await this.target.verifyDatabase(item.database);
        assertDatabaseInventory(item, existing);
        await this.target.markDatabaseVerified(bundle.bundleId, item.database);
        // Re-verification during resume is not a new restore and must not
        // re-trigger deterministic interruption injection.
        continue;
      }
      await this.target.restoreRecoveryEnvelope(item.database, item.recovery, passphrase);
      await this.target.importEncryptedDatabase(item.database, item.expData);
      const verified = await this.target.verifyDatabase(item.database);
      assertDatabaseInventory(item, verified);
      await this.target.markDatabaseVerified(bundle.bundleId, item.database);
      await this.afterDatabaseRestored?.(item.database);
    }
    await this.target.promoteStaging(bundle.bundleId, names, payload.ownerMetadata);
    return { restoredDatabases: names };
  }
}
