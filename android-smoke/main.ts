import type { SqliteBackupPort } from "../src/security/encrypted-backup.js";

type SmokeMarker = { emit(options: { message: string }): Promise<void> };
let smokeMarker: SmokeMarker | undefined;
const status = document.querySelector<HTMLPreElement>("#status");
const exportButton = document.querySelector<HTMLButtonElement>("#export-backup");
const exportResult = document.querySelector<HTMLElement>("#export-result");
let exportEncryptedBackup: (() => Promise<void>) | undefined;
exportButton?.addEventListener("click", () => {
  if (!exportEncryptedBackup) return;
  exportButton.disabled = true;
  if (exportResult) exportResult.textContent = "Opening Android file picker…";
  void exportEncryptedBackup().catch(error => {
    if (exportResult) exportResult.textContent = "Export failed: " + (error instanceof Error ? error.message : String(error));
    if (exportButton) exportButton.disabled = false;
  });
});
function report(message: string): void {
  if (status) status.textContent = message;
  if (message.startsWith("MYFIN_ANDROID_SMOKE:BACKUP_READY")) {
    if (exportButton) exportButton.disabled = false;
    const intro = document.querySelector<HTMLElement>("#intro");
    if (intro) intro.textContent = "Encrypted backup is ready. Export it now and choose a destination you can find later.";
    if (exportResult) exportResult.textContent = "Encrypted backup is staged inside the app. Tap Export encrypted backup to save a copy.";
  }
  if (smokeMarker) {
    void smokeMarker.emit({ message }).catch(error => {
      // Never write bridge errors or native payloads to Android Logcat.
    });
  }
}
window.addEventListener("error", event => report("MYFIN_ANDROID_SMOKE:JS_WINDOW_ERROR " + (event.message || "unknown") + " " + (event.filename || "") + ":" + event.lineno));
window.addEventListener("unhandledrejection", event => report("MYFIN_ANDROID_SMOKE:JS_UNHANDLED_REJECTION " + String(event.reason)));
function checkpoint(name: string): void { report("MYFIN_ANDROID_SMOKE:CHECKPOINT " + name); }
function fail(message: string): never {
  report("MYFIN_ANDROID_SMOKE:FAIL " + message);
  throw new Error(message);
}

async function run(): Promise<void> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core");
  smokeMarker = registerPlugin<SmokeMarker>("MyfinSmokeMarker");
  await smokeMarker.emit({ message: "MYFIN_ANDROID_SMOKE:JS_BOOTSTRAP_EXECUTED" });
  report("MYFIN_ANDROID_SMOKE:JS_ENTRY_EXECUTED");
  const { CapacitorSQLite } = await import("@capacitor-community/sqlite");
  const { CapacitorSqliteDatabase } = await import("../src/storage/capacitor.js");
  const { AndroidKeystoreSecretProvider } = await import("../src/security/android-keystore.js");
  const { MyfinEncryptedBackupService } = await import("../src/security/encrypted-backup.js");
  checkpoint("RUN_ENTERED");
  if (Capacitor.getPlatform() !== "android") fail("Expected native Android platform.");
  const smokeAcceptanceEnabled = import.meta.env.VITE_MYFIN_ANDROID_SMOKE_ACCEPTANCE === "1";
  const smokeOwnerCredential = import.meta.env.VITE_MYFIN_ANDROID_SMOKE_OWNER_CREDENTIAL;
  if (!smokeAcceptanceEnabled || typeof smokeOwnerCredential !== "string" || smokeOwnerCredential.length < 16) {
    fail("CI-only Android smoke owner enrollment configuration is missing.");
  }
  const { AndroidLocalOwnerVault } = await import("../src/security/android-owner-vault.js");
  const ownerVault = new AndroidLocalOwnerVault();
  if (!(await ownerVault.isUnlocked())) {
    if (await ownerVault.hasOwner()) {
      await ownerVault.unlock({ ownerId: "", unlockCredential: smokeOwnerCredential });
    } else {
      await ownerVault.enroll({
        displayName: "MYFIN Android Smoke",
        locale: "en",
        unlockCredential: smokeOwnerCredential
      });
    }
  }
  if (!(await ownerVault.isUnlocked())) fail("Synthetic smoke owner session was not established.");
  report("MYFIN_ANDROID_SMOKE:OWNER_UNLOCK_PASS");
  // Explicitly opt into the native fixture allowlist. Native code restricts
  // this to debuggable builds and three exact synthetic database identifiers.
  await new AndroidKeystoreSecretProvider().enableAcceptanceFixtureMode();
  report("MYFIN_ANDROID_SMOKE:FIXTURE_MODE_ENABLED");
  checkpoint("WEBVIEW_CAPACITOR_READY");
  await smokeMarker.emit({ message: "NATIVE_PLUGIN_BRIDGE_READY" });
  const sqlite = CapacitorSQLite as unknown as SqliteBackupPort & {
    isDatabaseEncrypted(options: { database: string }): Promise<{ result: boolean }>;
    isDatabase(options: { database: string }): Promise<{ result: boolean }>;
    deleteDatabase(options: { database: string }): Promise<void>;
  };
  checkpoint("KEYVAULT_PROVIDER_CONSTRUCT_BEGIN");
  const keyVault = new AndroidKeystoreSecretProvider();
  exportEncryptedBackup = async () => {
    const result = await keyVault.exportSmokeBackupFile();
    if (exportResult) exportResult.textContent = "Export complete. Saved " + result.bytes.toLocaleString() + " bytes. Keep this file before uninstalling the app.";
    report("MYFIN_ANDROID_SMOKE:BACKUP_EXPORT_PASS bytes=" + result.bytes);
    if (exportButton) exportButton.disabled = false;
  };
  checkpoint("KEYVAULT_PROVIDER_CONSTRUCTED");
  const backupService = new MyfinEncryptedBackupService(sqlite, keyVault);
  const dbName = "myfin_android_smoke";
  const backupPassphrase = "synthetic-backup-passphrase-2026";
  checkpoint("BACKUP_FILE_READ_BEGIN");
  let backupReadTimeout: ReturnType<typeof setTimeout> | undefined;
  const stagedBackup = await Promise.race([
    keyVault.readSmokeBackupFile(),
    new Promise<never>((_, reject) => {
      backupReadTimeout = setTimeout(
        () => reject(new Error("Android Keystore plugin readSmokeBackupFile did not resolve within 15 seconds.")),
        15000
      );
    })
  ]).finally(() => {
    if (backupReadTimeout !== undefined) clearTimeout(backupReadTimeout);
  });
  checkpoint("BACKUP_FILE_READ_COMPLETE");

  // Second-install path: app data and Android Keystore namespace are new. Only
  // the encrypted backup file is carried across the uninstall/reinstall boundary.
  if (stagedBackup) {
    checkpoint("FRESH_INSTALL_RESTORE_BEGIN");
    const restored = await backupService.restoreBackup(stagedBackup, backupPassphrase);
    if (restored.database !== dbName) fail("Fresh-install restore returned an unexpected database name.");
    const restoredDb = await CapacitorSqliteDatabase.open({ database: dbName, encrypted: true, encryptionSecretProvider: keyVault });
    const rows = await restoredDb.query<{ id: string; value: string }>("SELECT id,value FROM smoke_records");
    if (rows.length !== 1 || rows[0]?.value !== "MYFIN_ANDROID_SMOKE_SENTINEL") fail("Separate-install recovery did not restore the synthetic record.");
    // Capacitor SQLite 8.1.1's isDatabaseEncrypted() classifier probes the
    // plugin-global secret store and can report false for a valid per-database
    // Keystore key. Encryption is instead a hard gate above: restoreBackup()
    // and open() independently open the SQLCipher file with that exact key and
    // require cipher_integrity_check errorRows=0 plus SQLite integrity_check=ok.
    try {
      const detector = await sqlite.isDatabaseEncrypted({ database: dbName });
      report("MYFIN_ANDROID_SMOKE:PLUGIN_ENCRYPTION_STATE diagnostic=" + String(detector.result));
    } catch (error) {
      report("MYFIN_ANDROID_SMOKE:PLUGIN_ENCRYPTION_STATE_ERROR " + String(error));
    }

    // Keep the restored SQLCipher database open with a live WAL and a file-backed
    // TEMP database so the host can inspect all app-private files for plaintext.
    // journal_mode PRAGMAs return rows on Android; use query(), not execute(),
    // whose native plugin contract is limited to non-row-returning statements.
    const journalMode = await restoredDb.query<{ journal_mode: string }>("PRAGMA journal_mode=WAL");
    if (journalMode[0]?.journal_mode?.toLowerCase() !== "wal") fail("SQLite did not enter WAL mode for sidecar verification.");
    const walAutoCheckpoint = await restoredDb.query<{ wal_autocheckpoint: number }>("PRAGMA wal_autocheckpoint=0");
    if (Number(walAutoCheckpoint[0]?.wal_autocheckpoint) !== 0) fail("SQLite did not disable WAL auto-checkpointing for live sidecar verification.");
    await restoredDb.execute("CREATE TABLE IF NOT EXISTS sidecar_wal_probe(value TEXT NOT NULL)");
    await restoredDb.run("INSERT INTO sidecar_wal_probe(value) VALUES(?)", ["MYFIN_WAL_SENTINEL"]);
    // Unlike journal_mode and wal_autocheckpoint, temp_store=FILE is a
    // setter PRAGMA with no result row in Capacitor SQLite 8.1.1. Execute it
    // through execute(), then independently read back the connection setting.
    await restoredDb.execute("PRAGMA temp_store=FILE");
    const tempStore = await restoredDb.query<{ temp_store: number }>("PRAGMA temp_store");
    if (Number(tempStore[0]?.temp_store) !== 1) fail("SQLite did not enable file-backed temporary storage.");
    // A file-backed TEMP database can retain pages in SQLite's temp page cache.
    // Constrain that cache so this multi-megabyte probe must spill to an actual
    // private temp file instead of merely reporting temp_store=FILE.
    await restoredDb.execute("PRAGMA temp.cache_size=10");
    const tempCacheSize = await restoredDb.query<{ cache_size: number }>("PRAGMA temp.cache_size");
    if (Number(tempCacheSize[0]?.cache_size) !== 10) fail("SQLite did not apply the bounded TEMP page cache.");
    const tempCompileOptions = await restoredDb.query<{ compile_options: string }>("PRAGMA compile_options");
    await restoredDb.execute("CREATE TEMP TABLE sidecar_temp_probe(value TEXT NOT NULL)");
    for (let i = 0; i < 512; i++) {
      await restoredDb.run("INSERT INTO sidecar_temp_probe(value) VALUES(?)", ["MYFIN_TEMP_SENTINEL_" + i + "_" + "x".repeat(4096)]);
    }
    const tempDatabaseList = await restoredDb.query<{ seq: number; name: string; file: string }>("PRAGMA database_list");
    const tempRowCount = await restoredDb.query<{ count: number }>("SELECT COUNT(*) AS count FROM temp.sidecar_temp_probe");
    const tempDiagnostics = {
      tempStore: Number(tempStore[0]?.temp_store),
      tempCacheSize: Number(tempCacheSize[0]?.cache_size),
      tempDatabases: tempDatabaseList.filter(item => item.name === "temp"),
      tempRows: Number(tempRowCount[0]?.count),
      compileOptions: tempCompileOptions.map(item => item.compile_options).filter(value => /TEMP_STORE|TEMP_CACHE/i.test(value))
    };
    report("MYFIN_ANDROID_SMOKE:TEMP_STORAGE_DIAGNOSTICS " + JSON.stringify(tempDiagnostics));
    await smokeMarker.emit({ message: "MYFIN_ANDROID_SMOKE:TEMP_STORAGE_DIAGNOSTICS " + JSON.stringify(tempDiagnostics) });

    // Keep a read transaction pinned on the WAL database while the host
    // snapshots the app-private directory. The committed WAL probe above
    // creates frames; this reader prevents a connection-level checkpoint or
    // cleanup from removing the live -wal/-shm pair before the archive scan.
    let signalWalReady: (() => void) | undefined;
    let rejectWalReady: ((error: unknown) => void) | undefined;
    const walReady = new Promise<void>((resolve, reject) => {
      signalWalReady = resolve;
      rejectWalReady = reject;
    });
    const walHold = restoredDb.transaction(async tx => {
      const rows = await tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM sidecar_wal_probe");
      if (Number(rows[0]?.count) !== 1) fail("WAL probe row was not visible inside the pinned read transaction.");
      report("MYFIN_ANDROID_SMOKE:WAL_READY read-transaction-pinned");
      signalWalReady?.();
      await new Promise(resolve => setTimeout(resolve, 30000));
    });
    void walHold.catch(error => rejectWalReady?.(error));
    await walReady;

    const journalDbName = "myfin_journal_smoke";
    const journalDb = await CapacitorSqliteDatabase.open({ database: journalDbName, encrypted: true, mode: "secret", encryptionSecretProvider: keyVault });
    const rollbackJournalMode = await journalDb.query<{ journal_mode: string }>("PRAGMA journal_mode=DELETE");
    if (rollbackJournalMode[0]?.journal_mode?.toLowerCase() !== "delete") fail("SQLite did not enter DELETE journal mode for rollback-journal verification.");
    await journalDb.execute("CREATE TABLE IF NOT EXISTS sidecar_journal_probe(value TEXT NOT NULL)");
    let signalJournalReady: (() => void) | undefined;
    const journalReady = new Promise<void>(resolve => { signalJournalReady = resolve; });
    const journalHold = journalDb.transaction(async tx => {
      await tx.run("INSERT INTO sidecar_journal_probe(value) VALUES(?)", ["MYFIN_JOURNAL_SENTINEL"]);
      report("MYFIN_ANDROID_SMOKE:JOURNAL_READY");
      signalJournalReady?.();
      await new Promise(resolve => setTimeout(resolve, 30000));
    });
    await journalReady;
    report("MYFIN_ANDROID_SMOKE:SIDECAR_READY wal-temp-rollback-journal-open");
    await journalHold;
    checkpoint("JOURNAL_HOLD_COMPLETE");
    await walHold;
    checkpoint("WAL_HOLD_COMPLETE");
    await journalDb.close();
    await restoredDb.close();
    checkpoint("SIDECAR_DATABASES_CLOSED");
    report("MYFIN_ANDROID_SMOKE:SIDECAR_PASS encrypted-wal-shm-journal-temp-private-files");
    report("MYFIN_ANDROID_SMOKE:RESTORE_PASS separate-install-keystore-recovery-encrypted-import");
    return;
  }


  checkpoint("PENDING_ROTATION_READ_BEGIN");
  const pending = await keyVault.getPendingDatabaseKeyRotation(dbName);
  checkpoint("PENDING_ROTATION_READ_COMPLETE");
  if (pending.pending) {
    if (!pending.oldSecret || !pending.newSecret) fail("Pending rotation record is incomplete.");
    const recoveredDb = await CapacitorSqliteDatabase.open({ database: dbName, encrypted: true, encryptionSecretProvider: keyVault });
    const recoveredRows = await recoveredDb.query<{ id: string; value: string }>("SELECT id,value FROM smoke_records");
    if (recoveredRows.length !== 1 || recoveredRows[0]?.value !== "MYFIN_ANDROID_SMOKE_SENTINEL") fail("Database did not survive interrupted key rotation.");
    if (await keyVault.verifyDatabaseKey(dbName, pending.oldSecret)) fail("Old SQLCipher key still opens after recovery.");
    if (!(await keyVault.verifyDatabaseKey(dbName, pending.newSecret))) fail("Recovered SQLCipher key failed integrity verification.");
    if ((await keyVault.getPendingDatabaseKeyRotation(dbName)).pending) fail("Startup did not reconcile the pending rotation.");
    const recoveredBackup = await backupService.exportBackup(dbName, backupPassphrase);
    if (!recoveredBackup.includes("MYFIN-ENCRYPTED-BACKUP") || recoveredBackup.includes("MYFIN_ANDROID_SMOKE_SENTINEL")) fail("Encrypted backup is missing or exposes plaintext.");
    await keyVault.writeSmokeBackupFile(recoveredBackup);
    await recoveredDb.close();
    // Destructively remove the real AndroidKeyStore alias only after the
    // encrypted database backup and recovery envelope are safely staged.
    if (!(await keyVault.verifyKeystoreAliasLossFailsClosed(dbName))) {
      fail("Actual Android Keystore alias loss did not fail closed.");
    }
    report("MYFIN_ANDROID_SMOKE:KEYSTORE_ALIAS_LOSS_FAIL_CLOSED alias-absent-wrapped-key-preserved");
    report("MYFIN_ANDROID_SMOKE:BACKUP_READY rotation-reconciled-encrypted-export");
    return;
  }

  // First-install path: create synthetic data, verify rollback, rotate key, and
  // create the portable encrypted backup for the second installation.
  checkpoint("KEYSTORE_GET_OR_CREATE_BEGIN");
  const originalSecret = await keyVault.getOrCreateSecret(dbName);
  checkpoint("KEYSTORE_GET_OR_CREATE_COMPLETE");
  const recoveryPassphrase = "synthetic-recovery-passphrase-2026";
  checkpoint("RECOVERY_EXPORT_BEGIN");
  const recoveryEnvelope = await keyVault.exportRecoveryEnvelope(recoveryPassphrase, dbName);
  checkpoint("RECOVERY_EXPORT_COMPLETE");
  let wrongPassphraseRejected = false;
  try {
    await keyVault.restoreRecoveryEnvelope(recoveryEnvelope, "incorrect-recovery-passphrase", dbName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    wrongPassphraseRejected = message.includes("Recovery failed");
    if (!wrongPassphraseRejected) fail("Wrong-passphrase probe failed for a non-cryptographic reason: " + message);
  }
  if (!wrongPassphraseRejected) fail("Recovery envelope accepted an incorrect passphrase.");
  checkpoint("RECOVERY_WRONG_PASSPHRASE_CRYPTO_REJECTED");
  checkpoint("RECOVERY_RESTORE_BEGIN");
  await keyVault.restoreRecoveryEnvelope(recoveryEnvelope, recoveryPassphrase, dbName);
  checkpoint("RECOVERY_RESTORE_COMPLETE");
  if (await keyVault.getOrCreateSecret(dbName) !== originalSecret) fail("Recovery envelope did not preserve the original database key.");

  checkpoint("SQLITE_OPEN_BEGIN");
  let db = await CapacitorSqliteDatabase.open({
    database: dbName, encrypted: true, mode: "secret", encryptionSecretProvider: keyVault
  });
  checkpoint("SQLITE_OPEN_COMPLETE");
  // Keep the plugin's file-state classifier as diagnostic evidence only.
  // The adapter has already required an independent native SQLCipher open
  // with the exact Keystore key and cipher_integrity_check == "ok".
  try {
    const detector = await sqlite.isDatabaseEncrypted({ database: dbName });
    report("MYFIN_ANDROID_SMOKE:PLUGIN_ENCRYPTION_STATE result=" + String(detector.result));
  } catch (error) {
    report("MYFIN_ANDROID_SMOKE:PLUGIN_ENCRYPTION_STATE_ERROR " + String(error));
  }
  await db.execute("CREATE TABLE IF NOT EXISTS smoke_records (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
  await db.run("INSERT OR REPLACE INTO smoke_records(id,value) VALUES(?,?)", ["committed", "MYFIN_ANDROID_SMOKE_SENTINEL"]);
  try {
    await db.transaction(async tx => {
      await tx.run("INSERT INTO smoke_records(id,value) VALUES(?,?)", ["rolled_back", "must-not-persist"]);
      throw new Error("intentional rollback probe");
    });
    fail("Rollback probe unexpectedly committed.");
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "intentional rollback probe") throw error;
  }
  const inside = await db.query<{ id: string; value: string }>("SELECT id,value FROM smoke_records ORDER BY id");
  if (inside.length !== 1 || inside[0]?.id !== "committed") fail("Transaction rollback did not preserve only the committed row.");
  checkpoint("SQLITE_TRANSACTION_ROLLBACK_VERIFIED");
  await db.close();

  checkpoint("FAIL_CLOSED_CHECK_BEGIN");
  if (!(await keyVault.verifyMissingKeyFailsClosed(dbName))) fail("Missing active key was not rejected for an existing encrypted database.");
  checkpoint("FAIL_CLOSED_CHECK_COMPLETE");
  checkpoint("KEYSTORE_DIAGNOSTICS_BEGIN");
  const keystore = await keyVault.getKeystoreDiagnostics();
  report("MYFIN_ANDROID_SMOKE:KEYSTORE_DIAGNOSTICS " + JSON.stringify(keystore));

  checkpoint("KEY_ROTATION_PREPARE_BEGIN");
  const stagedRotation = await keyVault.prepareDatabaseKeyRotation(dbName);
  checkpoint("KEY_ROTATION_PREPARE_COMPLETE");
  checkpoint("SQLCIPHER_REKEY_BEGIN");
  const rekeyResult = await keyVault.rekeyDatabaseKey({ database: dbName, ...stagedRotation });
  if (rekeyResult.valid !== true || rekeyResult.pendingPreserved !== true ||
      rekeyResult.cipherIntegrityErrorRows !== 0 || rekeyResult.sqliteIntegrityResult !== "ok") {
    fail("Native database-scoped SQLCipher rekey did not verify or preserve its pending journal.");
  }
  if (!(await keyVault.verifyDatabaseKey(dbName, stagedRotation.newSecret))) {
    fail("Independent Keystore-key verification failed after database-scoped SQLCipher rekey.");
  }
  checkpoint("SQLCIPHER_REKEY_COMPLETE");
  report("MYFIN_ANDROID_SMOKE:ROTATION_PENDING restart-required-before-keystore-promotion");
}

checkpoint("RUN_DISPATCHED");
run().catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  report("MYFIN_ANDROID_SMOKE:FAIL " + message);
});
