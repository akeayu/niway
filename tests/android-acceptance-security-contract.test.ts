import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

const readRepoFile = (path: string) => readFile(new URL("../" + path, import.meta.url), "utf8");

describe("MYFIN Android acceptance security contract", () => {
  it("fails closed and recovers PIN/biometric access when Android Keystore keys are invalidated", async () => {
    const native = await readRepoFile("native/android/MyfinOwnerVaultPlugin.java");
    expect(native).toContain("protectPinVerifier(derived,false)");
    expect(native).toContain("The PIN protection key is unavailable");
    expect(native).toContain("clearPinState()");
    expect(native).toContain("KeyPermanentlyInvalidatedException");
    expect(native).toContain("clearBiometricState()");
    expect(native).toContain("Biometric enrollment is no longer valid");
  });

  it("keeps backup import out of authentication and prevents duplicate startup migrations", async () => {
    const html = await readRepoFile("app/index.html");
    const app = await readRepoFile("app/main.ts");
    expect(html).not.toContain("ownerBackupFile");
    expect(html).not.toContain("ownerUnlockBackupFile");
    expect(html).not.toContain("Restore an encrypted backup (optional)");
    expect(app).not.toContain("ownerBackupFile");
    expect(app).not.toContain("ownerUnlockBackupFile");
    expect(app).not.toContain("restoreSelectedBackup");
    expect(app.match(/id:"006_business_vault_registry\.sql"/g)).toHaveLength(1);
    expect(app).toContain("await applyAsyncMigrations(db, FINANCE_MIGRATIONS);");
    expect(app).not.toContain("...FINANCE_MIGRATIONS,");
  });

  it("checks the registered USD account code on first install and after process restart", async () => {
    const main = await readRepoFile("app/main.ts");
    expect(main.match(/account\.code==="4000-USD"&&account\.currency==="USD"/g)).toHaveLength(2);
    expect(main).not.toMatch(/account\.code==="4000"&&account\.currency==="USD"/);
  });

  it("waits for slow native owner KDF and workspace initialization before accepting correct-passphrase unlock", async () => {
    const app = await readRepoFile("app/main.ts");
    expect(app).toContain('await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"correct-credential screen unlock",90000);');
    expect(app).toContain('if(!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked())return true;');
    expect(app).toContain('await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"correct-PIN screen unlock",90000);');
    expect(app).toContain('await showLocalOwnerGate(true);\n      $<HTMLInputElement>("ownerUnlockCredential").value=credential;\n      submitLocalOwnerForm("ownerUnlockForm");\n      await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"owner unlock screen after process restart",90000);');
    const lifecycle = await readRepoFile("scripts/android-owner-vault-acceptance.sh");
    expect(lifecycle).toContain('for attempt in $(seq 1 90); do');
  });

  it("keeps owner-vault Logcat capture strictly allowlisted and redacted", async () => {
    const script = await readRepoFile("scripts/android-owner-vault-acceptance.sh");
    expect(script.match(/adb logcat -d/g)).toHaveLength(1);
    expect(script).toContain("MYFIN_OWNER_ACCEPTANCE:I");
    expect(script).not.toContain("MYFIN_KEYVAULT_TRACE:I");
    expect(script).toContain("*:S");
    expect(script).toContain("[REDACTED_BASE64_SECRET]");
    expect(script).not.toContain("adb logcat -d -s");
  });

  it("removes broad and crash-buffer logging from every Android acceptance script", async () => {
    const paths = [
      "scripts/verify-android-full-app-acceptance.sh",
      "scripts/verify-android-smoke.sh",
      "scripts/verify-webview-control-only.sh",
      "scripts/verify-android-finance-persistence.sh"
    ];
    for (const path of paths) {
      const script = await readRepoFile(path);
      expect(script, path).not.toMatch(/adb logcat[^\n]*-b (?:all|crash)/);
      if (path === "scripts/verify-android-smoke.sh") {
        // Permit only the redacted, bounded native diagnostic tag in this smoke harness.
        expect(script.match(/MYFIN_KEYVAULT_TRACE:I/g)).toHaveLength(2);
        expect(script).toContain("-s MYFIN_ANDROID_SMOKE:I MYFIN_SQLCIPHER_VERIFY:I MYFIN_STARTUP_TIMING:I MYFIN_KEYVAULT_TRACE:I");
      } else {
        expect(script, path).not.toMatch(/MYFIN_KEYVAULT_TRACE|Capacitor\/Console|AndroidRuntime:E/);
      }
    }
    const keyVault = await readRepoFile("native/android/MyfinKeyVaultPlugin.java");
    expect(keyVault).toContain("String sanitized = message.replaceAll(");
    expect(keyVault).toContain("Math.min(sanitized.length(), 180)");
  });

  it("establishes an owner session in the CI-only Android smoke harness before database-key access", async () => {
    const smoke = await readRepoFile("android-smoke/main.ts");
    const workflow = await readRepoFile(".github/workflows/android-sqlcipher.yml");
    expect(smoke).toContain('VITE_MYFIN_ANDROID_SMOKE_ACCEPTANCE === "1"');
    expect(smoke).toContain('VITE_MYFIN_ANDROID_SMOKE_OWNER_CREDENTIAL');
    expect(smoke).toContain("new AndroidLocalOwnerVault()");
    expect(smoke).toContain("await ownerVault.enroll({");
    expect(smoke).toContain("await ownerVault.unlock({ ownerId: \"\", unlockCredential: smokeOwnerCredential })");
    expect(smoke).toContain('MYFIN_ANDROID_SMOKE:OWNER_UNLOCK_PASS');
    expect(workflow).toContain('VITE_MYFIN_ANDROID_SMOKE_ACCEPTANCE: "1"');
    expect(workflow).toContain('VITE_MYFIN_ANDROID_SMOKE_OWNER_CREDENTIAL: "MYFIN-CI-owner-passphrase-2026"');
    const productionApp = await readRepoFile("app/main.ts");
    expect(productionApp).not.toContain("VITE_MYFIN_ANDROID_SMOKE_OWNER_CREDENTIAL");
    expect(productionApp).not.toContain("MYFIN Android Smoke");
  });

  it("uses only dedicated non-sensitive native markers for full-app and smoke acceptance", async () => {
    const app = await readRepoFile("app/main.ts");
    const smoke = await readRepoFile("android-smoke/main.ts");
    const financeSmoke = await readRepoFile("app/finance-persistence-smoke.ts");
    const plugin = await readRepoFile("native/android/MyfinSmokeMarkerPlugin.java");
    expect(app).toContain('emitNativeSmokeMarker("NIWAY_MIGRATION_GATE_ACCEPTANCE:PASS")');
    expect(app).not.toContain('registerPlugin<MyfinSmokeMarker>("MyfinSmokeMarker")');
    expect(app).toContain('await emitAcceptanceMarker("MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS")');
    expect(app).not.toMatch(/console\.(?:log|error)\("MYFIN_FULL_APP_ACCEPTANCE:[^"]+",\s*(?:JSON\.stringify|error)/);
    expect(smoke).toContain('MYFIN_ANDROID_SMOKE:JS_BOOTSTRAP_EXECUTED');
    expect(smoke).not.toContain('console.log(message)');
    expect(smoke).not.toMatch(/console\.error\([^)]*error/);
    expect(financeSmoke).not.toContain("console.log(message)");
    expect(plugin).toContain('message.matches("MYFIN_ANDROID_SMOKE:');
    expect(plugin).toContain('message.matches("MYFIN_FULL_APP_ACCEPTANCE:');
    expect(plugin).toContain('message.matches("MYFIN_FINANCE_PERSISTENCE:');
    expect(plugin).toContain('message.matches("MYFIN_SQLCIPHER_VERIFY database=');
    const keystore = await readRepoFile("src/security/android-keystore.ts");
    expect(keystore).toContain('registerPlugin<NativeSmokeMarker>("MyfinSmokeMarker")');
    expect((keystore.match(/registerPlugin<NativeSmokeMarker>\("MyfinSmokeMarker"\)/g) ?? [])).toHaveLength(1);
    expect(keystore).toContain("nativeSmokeMarker.emit({ message })");
    expect(keystore).not.toContain("console.info(");
    expect(plugin).not.toContain('Log.i(TAG, message)');
  });

  it("allows SQLCipher fixture verification only for fixed debug migration databases and shares one migration bridge", async () => {
    const keyVault = await readRepoFile("native/android/MyfinKeyVaultPlugin.java");
    expect(keyVault).toContain('prefs().getBoolean("niway_acceptance_fixture_mode", false)');
    expect(keyVault).toContain("isAcceptanceFixtureDatabase(name)");
    expect(keyVault).toContain("if (!acceptanceFixtureMode) requireOwnerUnlocked();");
    const migration = await readRepoFile("src/security/niway-migration-android.ts");
    const fixtures = await readRepoFile("src/security/niway-migration-acceptance-fixtures.ts");
    expect(migration).toContain('registerPlugin<NativeMigrationBridge>("NiwayMigration")');
    expect(migration).toContain("writeNiwayAcceptanceFixtureToDownloads");
    expect(fixtures).not.toContain('registerPlugin("NiwayMigration")');
    expect(fixtures).toContain("writeNiwayAcceptanceFixtureToDownloads(");
  });

  it("restricts native acceptance fixture mode to exact synthetic databases and gates smoke recovery on debug fixture opt-in", async () => {
    const keyVault = await readRepoFile("native/android/MyfinKeyVaultPlugin.java");
    const start = keyVault.indexOf("static boolean isAcceptanceFixtureDatabase(String database)");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = keyVault.slice(start, keyVault.indexOf("\n    }", start));
    expect(body).toContain('"niway_acceptance_personal_source".equals(database)');
    expect(body).toContain('"niway_acceptance_business_source".equals(database)');
    expect(body).toContain('"myfin_android_smoke".equals(database)');
    expect(body).toContain('"myfin_journal_smoke".equals(database)');
    expect(body.match(/\.equals\(database\)/g)).toHaveLength(4);
    expect(body).not.toContain("startsWith");
    expect(body).not.toContain("matches(");
    expect(body).not.toContain('"myfin_finance_v2"');
    expect(body).not.toContain('"myfin_business_');
    expect(keyVault).toContain("if (!isAcceptanceFixtureDatabase(database))");
    expect(keyVault).toContain("requireOwnerUnlocked();");
    const recoveryGate = keyVault.slice(keyVault.indexOf("private org.json.JSONObject requireImportingMigrationJournal"), keyVault.indexOf("@PluginMethod", keyVault.indexOf("private org.json.JSONObject requireImportingMigrationJournal")));
    expect(recoveryGate).toContain('getBoolean("niway_acceptance_fixture_mode", false)');
    expect(recoveryGate).toContain('"myfin_android_smoke".equals(database)');
    expect(recoveryGate).toContain("RECOVERY_FIXTURE_AUTHORIZED");
    expect(recoveryGate).toContain("return requireMigrationJournal(database, false);");
    const smoke = await readRepoFile("android-smoke/main.ts");
    expect(smoke).toContain("enableAcceptanceFixtureMode()");
    expect(smoke).toContain("RECOVERY_WRONG_PASSPHRASE_CRYPTO_REJECTED");
    expect(smoke).toContain('message.includes("Recovery failed")');
  });
  it("uses a named-file SQLCipher rekey and preserves the Keystore journal until verified promotion", async () => {
    const native = await readRepoFile("native/android/MyfinKeyVaultPlugin.java");
    const rekeyStart = native.indexOf("public synchronized void rekeyDatabaseKey(PluginCall call)");
    expect(rekeyStart).toBeGreaterThanOrEqual(0);
    const rekeyEnd = native.indexOf("@PluginMethod", rekeyStart + 20);
    const rekey = native.slice(rekeyStart, rekeyEnd < 0 ? native.length : rekeyEnd);
    expect(rekey).toContain('databaseFile(name)');
    expect(rekey).toContain('SQLiteDatabase.OPEN_READWRITE');
    expect(rekey).toContain('PRAGMA rekey');
    expect(rekey).toContain('verifyDatabaseFileWithSecret(name, newSecret)');
    expect(rekey).toContain('verifyDatabaseFileWithSecret(name, oldSecret)');
    expect(rekey).toContain('pending_rotation_database');
    expect(rekey).toContain('pendingPreserved');
    expect(rekey).not.toContain('getListOfFiles');
    expect(rekey).not.toContain('commitDatabaseKeyRotation');
    const provider = await readRepoFile("src/security/android-keystore.ts");
    expect(provider).toContain('rekeyDatabaseKey: options => nativeVault.rekeyDatabaseKey(options)');
    expect(provider).not.toContain('CapacitorSQLite.changeEncryptionSecret');
    expect(provider).not.toContain('CapacitorSQLite.setEncryptionSecret');
    expect(provider).not.toContain('CapacitorSQLite.clearEncryptionSecret');
    const rotation = await readRepoFile("src/security/key-rotation.ts");
    expect(rotation).not.toContain('changeEncryptionSecret');
    expect(rotation).not.toContain('synchronizePluginSecret');
    const smoke = await readRepoFile("android-smoke/main.ts");
    expect(smoke).toContain('keyVault.rekeyDatabaseKey({ database: dbName, ...stagedRotation })');
  });

  it("keeps CI owner acceptance credentials out of the installable APK workflow", async () => {
    const workflow = await readRepoFile(".github/workflows/myfin-v1-local-first.yml");
    expect(workflow).toContain("Build CI-only owner-vault acceptance bundle");
    expect(workflow).toContain("myfin-ci-only-owner-vault-acceptance-debug-");
    expect(workflow).toContain("Build installable local-first owner-enrollment bundle");
    expect(workflow).toContain("VITE_MYFIN_LOCAL_FIRST: \"1\"");
    expect(workflow).toContain("myfin-local-first-device-debug-");
    expect(workflow).toContain("Download CI-only owner-vault acceptance APK");
    expect(workflow).toContain("MYFIN-CI-owner-passphrase-2026");
    expect(workflow).toContain("installable APK contains no CI-only enrollment credentials");
    const manifestPatcher = await readRepoFile("scripts/patch-android-manifest.mjs");
    const emulatorScript = await readRepoFile("scripts/android-owner-vault-acceptance.sh");
    expect(manifestPatcher).toContain('".ciacceptance"');
    expect(emulatorScript).toContain("com.myfin.app.ciacceptance");
    expect(emulatorScript).not.toMatch(/com\.myfin\.app(?!\.ciacceptance)/);
  });

  it("limits the standalone WebView console bridge to its one fixed marker", async () => {
    const build = await readRepoFile("scripts/build-webview-control.sh");
    const verify = await readRepoFile("scripts/verify-webview-control-only.sh");
    expect(build).toContain('if ("MYFIN_WEBVIEW_CONTROL_JS_EXECUTED".equals(message.message()))');
    expect(build).not.toContain('Log.i("WEBVIEW_CONTROL", message.message())');
    expect(verify).toContain('-s WEBVIEW_CONTROL:I');
    expect(verify).not.toMatch(/adb logcat[^\n]*-b (?:all|crash)/);
  });
});
