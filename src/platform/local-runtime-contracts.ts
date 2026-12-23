import type { AsyncSqliteDatabase, EncryptionSecretProvider } from "../storage/capacitor.js";

/**
 * Platform-neutral contracts for the local-first MYFIN runtime.
 *
 * Implementations belong to the platform boundary:
 * - Android: Capacitor SQLite + Android Keystore.
 * - Windows: Electron main process + SQLCipher + Windows DPAPI.
 *
 * Renderer/domain code must never receive raw database keys or arbitrary
 * filesystem/SQL capabilities. These interfaces intentionally describe
 * capabilities without pretending that a platform implementation exists.
 */
export type MyfinLocalPlatform = "android" | "windows";
export type MyfinLocalLocale = "am" | "en";

export interface LocalOwnerProfile {
  readonly ownerId: string;
  readonly displayName: string;
  readonly locale: MyfinLocalLocale;
  readonly createdAt: string;
}

export interface LocalOwnerSession {
  readonly owner: LocalOwnerProfile;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface LocalOwnerEnrollment {
  readonly displayName: string;
  readonly locale: MyfinLocalLocale;
  /** User-selected local unlock credential; implementations must never persist it. */
  readonly unlockCredential: string;
  /** Optional user-held recovery material; implementations store only derived/wrapped material. */
  readonly recoveryMaterial?: string;
}

export interface LocalOwnerUnlock {
  readonly ownerId: string;
  /** User-selected local unlock credential; implementations must never persist it. */
  readonly unlockCredential: string;
}

export interface LocalOwnerVault {
  hasOwner(): Promise<boolean>;
  enroll(input: LocalOwnerEnrollment): Promise<LocalOwnerSession>;
  unlock(input: LocalOwnerUnlock): Promise<LocalOwnerSession>;
  currentSession(): Promise<LocalOwnerSession | null>;
  lock(reason?: "user" | "timeout" | "background" | "restart"): Promise<void>;
}

/** Platform key storage protects a database key; it does not expose key bytes to UI. */
export interface LocalDatabaseKeyProvider extends EncryptionSecretProvider {
  readonly platform: MyfinLocalPlatform;
  deleteKey(database: string): Promise<void>;
}

/** Opens only encrypted databases and returns the shared async SQLite contract. */
export interface LocalEncryptedDatabaseProvider {
  readonly platform: MyfinLocalPlatform;
  openEncryptedDatabase(database: string): Promise<AsyncSqliteDatabase>;
}

/**
 * User-mediated file access for authenticated encrypted backup packages.
 * Implementations use Android SAF or Windows native file dialogs. A renderer
 * receives bytes only; it does not choose arbitrary filesystem paths.
 */
export interface LocalBackupFileAccess {
  readonly platform: MyfinLocalPlatform;
  readBackup(): Promise<Uint8Array | null>;
  writeBackup(suggestedName: string, encryptedPackage: Uint8Array): Promise<boolean>;
}

export interface MyfinLocalRuntime {
  readonly platform: MyfinLocalPlatform;
  readonly ownerVault: LocalOwnerVault;
  readonly databaseKeys: LocalDatabaseKeyProvider;
  readonly databases: LocalEncryptedDatabaseProvider;
  readonly backupFiles: LocalBackupFileAccess;
}

export function assertLocalRuntimePlatform(runtime: MyfinLocalRuntime, expected: MyfinLocalPlatform): void {
  if (runtime.platform !== expected ||
      runtime.ownerVault === undefined ||
      runtime.databaseKeys.platform !== expected ||
      runtime.databases.platform !== expected ||
      runtime.backupFiles.platform !== expected) {
    throw new Error("MYFIN local runtime platform adapters are incomplete or mismatched.");
  }
}
