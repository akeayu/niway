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
      expect(script, path).not.toMatch(/MYFIN_KEYVAULT_TRACE|Capacitor\/Console|AndroidRuntime:E/);
    }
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

  it("restricts debug fixture mode to exact synthetic sources and journal-promoted migration targets", async () => {
    const keyVault = await readRepoFile("native/android/MyfinKeyVaultPlugin.java");
    const sourceStart = keyVault.indexOf("static boolean isAcceptanceFixtureDatabase(String database)");
    expect(sourceStart).toBeGreaterThanOrEqual(0);
    const sourceBody = keyVault.slice(sourceStart, keyVault.indexOf("\n    }", sourceStart));
    expect(sourceBody).toContain('"niway_acceptance_personal_source".equals(database)');
    expect(sourceBody).toContain('"niway_acceptance_business_source".equals(database)');
    expect(sourceBody.match(/\.equals\(database\)/g)).toHaveLength(2);
    expect(sourceBody).not.toContain("startsWith");
    expect(sourceBody).not.toContain("matches(");

    const targetStart = keyVault.indexOf("static boolean isMigrationTargetDatabase(String database)");
    expect(targetStart).toBeGreaterThanOrEqual(0);
    const targetBody = keyVault.slice(targetStart, keyVault.indexOf("\n    }", targetStart));
    expect(targetBody).toContain('"myfin_finance_v2".equals(database)');
    expect(targetBody).toContain('database.matches("myfin_business_[a-f0-9]{32}")');
    expect(targetBody).not.toContain("startsWith");

    expect(keyVault).toContain("if (!isAcceptanceFixtureDatabase(database) && !isPromotedMigrationTarget(database))");
    expect(keyVault).toContain('private String activePreference(String database) {\n        // The current migration format restores one shared database key for the\n        // personal and business workspaces. Keep source fixtures on this slot only\n        // until their disposable databases and key have been exported and discarded.\n        return ACTIVE;\n    }');
    expect(keyVault).toContain('"PROMOTED".equals(journal.optString("status"))');
    expect(keyVault).toContain("migrationJsonArrayContains(databases, database)");
    expect(keyVault).toContain("if (!targetFile.isFile()) return false;");
    expect(keyVault).toContain("requireOwnerUnlocked();");
  });

  it("discards the shared synthetic source key after V1/V2 exports and before writing import fixtures", async () => {
    const fixtures = await readRepoFile("src/security/niway-migration-acceptance-fixtures.ts");
    const exportAt = fixtures.indexOf("const v2=await new NiwayMigrationService(source).exportBundle(PASS);");
    const discardAt = fixtures.indexOf("await keys.discardMigrationDatabaseKey();");
    const writeAt = fixtures.indexOf("writeNiwayAcceptanceFixtureToDownloads({fileName,content})");
    expect(exportAt).toBeGreaterThanOrEqual(0);
    expect(discardAt).toBeGreaterThan(exportAt);
    expect(writeAt).toBeGreaterThan(discardAt);
  });

  it("waits for DocumentsUI readiness and each Downloads navigation stage before selecting", async () => {
    const script = await readRepoFile("scripts/verify-niway-migration-acceptance.sh");
    expect(script).toContain("wait_for_documentsui 30");
    expect(script).toContain('wait_for_text "Downloads" 10');
    expect(script).toContain('wait_for_text "Files in Downloads" 15');
    expect(script).toContain('wait_for_text "$filename" 30');
    expect(script).toContain('saf-picker-roots-$attempt.xml');
  });

  it("passes Android run-as database inventory scripts as one quoted remote-shell argument", async () => {
    const script = await readRepoFile("scripts/verify-niway-migration-acceptance.sh");
    expect(script).toContain('adb shell "run-as com.niway.app sh -c \'test -d databases && ls -la databases\'"');
    expect(script).toContain('v1-restored-database-checksums.txt');
    expect(script).toContain('v2-restored-database-checksums.txt');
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
