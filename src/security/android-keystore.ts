import { registerPlugin } from "@capacitor/core";
import { CapacitorSQLite } from "@capacitor-community/sqlite";
import { reconcilePendingMyfinKeyRotation, type SqliteKeyRotationPort } from "./key-rotation.js";
import type { EncryptionSecretProvider } from "../storage/capacitor.js";

export interface RecoveryEnvelopeV1 {
  readonly version: 1;
  readonly kdf: "PBKDF2-HMAC-SHA256";
  readonly iterations: 600000;
  readonly salt: string;
  readonly iv: string;
  readonly ciphertext: string;
}

interface NativeKeyVault {
  enableAcceptanceFixtureMode(): Promise<void>;
  getOrCreateDatabaseKey(options: { database: string }): Promise<{ secret: string }>;
  getMigrationDatabaseKey(options: { database: string }): Promise<{ secret: string }>;
  discardMigrationDatabaseKey(): Promise<void>;
  configureBusinessPassword(options: { database: string; mode: "personal" | "business"; password?: string }): Promise<void>;
  configureMigratedBusinessPassword(options: { database: string; mode: "personal" | "business"; password?: string }): Promise<void>;
  unlockBusinessDatabase(options: { database: string; password: string }): Promise<{ unlocked: boolean }>;
  lockBusinessDatabase(options: { database: string }): Promise<{ locked: boolean }>;
  businessVaultStatus(options: { database: string }): Promise<{ mode: "unconfigured" | "personal" | "business"; unlocked: boolean }>;
  verifyMissingKeyFailsClosed(options: { database: string }): Promise<{ protected: boolean }>;
  verifyKeystoreAliasLossFailsClosed(options: { database: string }): Promise<{ protected: boolean; aliasAbsent: boolean; wrappedKeyPreserved: boolean }>;
  getKeystoreDiagnostics(): Promise<{ insideSecureHardware: boolean; securityLevel: string; strongBoxBacked: boolean; androidApi: number; deviceModel: string }>;
  exportRecoveryEnvelope(options: { passphrase: string; database: string }): Promise<RecoveryEnvelopeV1>;
  restoreRecoveryEnvelope(options: RecoveryEnvelopeV1 & { passphrase: string; database: string }): Promise<void>;
  prepareDatabaseKeyRotation(options: { database: string }): Promise<{ rotationId: string; oldSecret: string; newSecret: string }>;
  rekeyDatabaseKey(options: { database: string; rotationId: string; oldSecret: string; newSecret: string }): Promise<{ valid: boolean; cipherIntegrityErrorRows: number; sqliteIntegrityResult: string; pendingPreserved: boolean }>;
  getPendingDatabaseKeyRotation(options: { database: string }): Promise<{ pending: boolean; rotationId?: string; oldSecret?: string; newSecret?: string }>;
  commitDatabaseKeyRotation(options: { rotationId: string }): Promise<void>;
  abortDatabaseKeyRotation(options: { rotationId: string }): Promise<void>;
  writeSmokeBackupFile(options: { content: string }): Promise<{ saved: boolean }>;
  readSmokeBackupFile(): Promise<{ content: string | null }>;
  exportSmokeBackupFile(): Promise<{ saved: boolean; bytes: number; uri: string }>;
  writeEncryptedBackupFile(options: { content: string }): Promise<{ saved: boolean; bytes: number }>;
  exportEncryptedBackupFile(): Promise<{ saved: boolean; bytes: number; uri: string }>;
  verifyDatabaseKey(options: { database: string; secret: string }): Promise<{
    valid: boolean;
    cipherIntegrityErrorRows: number;
    sqliteIntegrityResult: string;
  }>;
}

const nativeVault = registerPlugin<NativeKeyVault>("MyfinKeyVault");
interface NativeSmokeMarker { emit(options: { message: string }): Promise<void> }
const nativeSmokeMarker = registerPlugin<NativeSmokeMarker>("MyfinSmokeMarker");

/** Reuse the single native marker proxy across app and security services. */
export async function emitNativeSmokeMarker(message: string): Promise<void> {
  await nativeSmokeMarker.emit({ message });
}

function requireAndroid(): void {
  if (!/android/i.test(globalThis.navigator?.userAgent ?? "")) {
    throw new Error("MYFIN database key lifecycle requires the native Android Keystore provider.");
  }
}

/** Native Android Keystore-backed key provider. Never replace with browser/localStorage storage. */
export class AndroidKeystoreSecretProvider implements EncryptionSecretProvider {
  async prepareForDatabaseOpen(database: string): Promise<void> {
    requireAndroid();
    await reconcilePendingMyfinKeyRotation(this.sqliteRotationPort(), {
      prepareDatabaseKeyRotation: () => this.prepareDatabaseKeyRotation(database),
      getPendingDatabaseKeyRotation: () => this.getPendingDatabaseKeyRotation(database),
      commitDatabaseKeyRotation: rotationId => this.commitDatabaseKeyRotation(rotationId),
      abortDatabaseKeyRotation: rotationId => this.abortDatabaseKeyRotation(rotationId)
    }, database);
  }

  sqliteRotationPort(): SqliteKeyRotationPort {
    return {
      rekeyDatabaseKey: options => nativeVault.rekeyDatabaseKey(options),
      verifyDatabaseKey: async options => ({ valid: await this.verifyDatabaseKey(options.database, options.secret) }),
      checkEncryptionSecret: async options => ({ result: (await CapacitorSQLite.checkEncryptionSecret(options)).result === true }),
      clearEncryptionSecret: () => CapacitorSQLite.clearEncryptionSecret(),
      setEncryptionSecret: options => CapacitorSQLite.setEncryptionSecret(options)
    };
  }

  /** Test-only path for the two deterministic encrypted databases on disposable CI emulators. */
  async enableAcceptanceFixtureMode(): Promise<void> {
    requireAndroid();
    await nativeVault.enableAcceptanceFixtureMode();
  }

  async getOrCreateSecret(database: string): Promise<string> {
    requireAndroid();
    const pending = await nativeVault.getPendingDatabaseKeyRotation({ database });
    if (pending.pending) throw new Error("A MYFIN database-key rotation is pending. Reconcile it before opening the encrypted database.");
    const result = await nativeVault.getOrCreateDatabaseKey({ database });
    if (!/^[A-Za-z0-9+/]{40,}={0,2}$/.test(result.secret)) {
      throw new Error("Android Keystore returned an invalid database key encoding.");
    }
    return result.secret;
  }

  async getMigrationDatabaseKey(database: string): Promise<string> {
    requireAndroid();
    if (database !== "myfin_finance_v2" && !/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid NIWAY migration database name.");
    const result = await nativeVault.getMigrationDatabaseKey({ database });
    if (!/^[A-Za-z0-9+/]{40,}={0,2}$/.test(result.secret)) throw new Error("Native migration key bridge returned an invalid key encoding.");
    return result.secret;
  }

  async discardMigrationDatabaseKey(): Promise<void> {
    requireAndroid();
    await nativeVault.discardMigrationDatabaseKey();
  }

  async configureBusinessPassword(database: string, mode: "personal" | "business", password?: string): Promise<void> {
    requireAndroid();
    if (!/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid business database identifier.");
    if (mode === "business" && (!password || password.length < 10 || password.length > 128)) {
      throw new Error("Use a business password between 10 and 128 characters.");
    }
    await nativeVault.configureBusinessPassword({ database, mode, ...(password ? { password } : {}) });
  }

  async configureMigratedBusinessPassword(database: string, mode: "personal" | "business", password?: string): Promise<void> {
    requireAndroid();
    if (!/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid migrated business database identifier.");
    if (mode === "business" && (!password || password.length < 10 || password.length > 128)) throw new Error("Use a business password between 10 and 128 characters.");
    await nativeVault.configureMigratedBusinessPassword({ database, mode, ...(password ? { password } : {}) });
  }

  async unlockBusinessDatabase(database: string, password: string): Promise<void> {
    requireAndroid();
    if (!/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid business database identifier.");
    if (password.length < 10 || password.length > 128) throw new Error("Enter the business password.");
    const result = await nativeVault.unlockBusinessDatabase({ database, password });
    if (result.unlocked !== true) throw new Error("Business vault did not confirm unlock.");
  }

  async lockBusinessDatabase(database: string): Promise<void> {
    requireAndroid();
    if (!/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid business database identifier.");
    const result = await nativeVault.lockBusinessDatabase({ database });
    if (result.locked !== true) throw new Error("Business vault did not confirm lock.");
  }

  async businessVaultStatus(database: string): Promise<{ mode: "unconfigured" | "personal" | "business"; unlocked: boolean }> {
    requireAndroid();
    if (!/^myfin_business_[a-f0-9]{32}$/.test(database)) throw new Error("Invalid business database identifier.");
    return nativeVault.businessVaultStatus({ database });
  }

  async exportRecoveryEnvelope(passphrase: string, database: string): Promise<RecoveryEnvelopeV1> {
    requireAndroid();
    if (passphrase.length < 12) throw new Error("Use a recovery passphrase of at least 12 characters.");
    return nativeVault.exportRecoveryEnvelope({ passphrase, database });
  }

  async verifyMissingKeyFailsClosed(database: string): Promise<boolean> {
    requireAndroid();
    const result = await nativeVault.verifyMissingKeyFailsClosed({ database });
    return result.protected === true;
  }

  async verifyKeystoreAliasLossFailsClosed(database: string): Promise<boolean> {
    requireAndroid();
    const result = await nativeVault.verifyKeystoreAliasLossFailsClosed({ database });
    return result.protected === true && result.aliasAbsent === true && result.wrappedKeyPreserved === true;
  }

  async getKeystoreDiagnostics(): Promise<{ insideSecureHardware: boolean; securityLevel: string; strongBoxBacked: boolean; androidApi: number; deviceModel: string }> {
    requireAndroid();
    return nativeVault.getKeystoreDiagnostics();
  }

  async stageEncryptedBackup(content: string): Promise<void> {
    requireAndroid();
    if (content.length < 64 || content.length > 100000000) throw new Error("Encrypted MYFIN backup size is invalid.");
    const result = await nativeVault.writeEncryptedBackupFile({ content });
    if (result.saved !== true || result.bytes < 64) throw new Error("Android did not stage the encrypted MYFIN backup.");
  }

  async exportEncryptedBackupFile(): Promise<{ saved: boolean; bytes: number; uri: string }> {
    requireAndroid();
    const result = await nativeVault.exportEncryptedBackupFile();
    if (result.saved !== true || result.bytes < 64 || !result.uri) throw new Error("Android did not confirm encrypted backup export.");
    return result;
  }

  async verifyDatabaseKey(database: string, secret: string): Promise<boolean> {
    requireAndroid();
    try {
      const result = await nativeVault.verifyDatabaseKey({ database, secret });
      const valid = result.valid === true &&
        result.cipherIntegrityErrorRows === 0 &&
        result.sqliteIntegrityResult === "ok";
      // Publish only fixed, non-secret acceptance evidence through the native
      // marker allowlist. Never forward SQLCipher/plugin diagnostics to WebView Logcat.
      if (valid && (database === "myfin_android_smoke" || database === "myfin_journal_smoke")) {
        const message = "MYFIN_SQLCIPHER_VERIFY database=" + database +
          " cipherIntegrityErrorRows=0 sqliteIntegrityResult=ok valid=true";
        await nativeSmokeMarker.emit({ message }).catch(() => undefined);
      }
      return valid;
    } catch {
      return false;
    }
  }

  async writeSmokeBackupFile(content: string): Promise<void> {
    requireAndroid();
    const result = await nativeVault.writeSmokeBackupFile({ content });
    if (!result.saved) throw new Error("Android did not persist the encrypted MYFIN smoke backup.");
  }

  async exportSmokeBackupFile(): Promise<{ saved: boolean; bytes: number }> {
    requireAndroid();
    const result = await nativeVault.exportSmokeBackupFile();
    if (result.saved !== true || result.bytes < 64) throw new Error("Android did not confirm a complete encrypted backup export.");
    return { saved: true, bytes: result.bytes };
  }

  async readSmokeBackupFile(): Promise<string | null> {
    requireAndroid();
    return (await nativeVault.readSmokeBackupFile()).content;
  }

  async prepareDatabaseKeyRotation(database: string): Promise<{ rotationId: string; oldSecret: string; newSecret: string }> {
    requireAndroid();
    return nativeVault.prepareDatabaseKeyRotation({ database });
  }

  async getPendingDatabaseKeyRotation(database: string): Promise<{ pending: boolean; rotationId?: string; oldSecret?: string; newSecret?: string }> {
    requireAndroid();
    return nativeVault.getPendingDatabaseKeyRotation({ database });
  }

  async commitDatabaseKeyRotation(rotationId: string): Promise<void> {
    requireAndroid();
    await nativeVault.commitDatabaseKeyRotation({ rotationId });
  }

  async abortDatabaseKeyRotation(rotationId: string): Promise<void> {
    requireAndroid();
    await nativeVault.abortDatabaseKeyRotation({ rotationId });
  }

  async restoreRecoveryEnvelope(envelope: RecoveryEnvelopeV1, passphrase: string, database: string): Promise<void> {
    requireAndroid();
    if (passphrase.length < 12) throw new Error("Use the recovery passphrase of at least 12 characters.");
    if (envelope.version !== 1 || envelope.kdf !== "PBKDF2-HMAC-SHA256" || envelope.iterations !== 600000) {
      throw new Error("Unsupported MYFIN recovery envelope version or KDF parameters.");
    }
    await nativeVault.restoreRecoveryEnvelope({ ...envelope, passphrase, database });
  }
}
