import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

const readRepoFile = (path: string) => readFile(new URL("../" + path, import.meta.url), "utf8");

describe("MYFIN Android acceptance security contract", () => {
  it("checks the registered USD account code on first install and after process restart", async () => {
    const main = await readRepoFile("app/main.ts");
    expect(main.match(/account\.code==="4000-USD"&&account\.currency==="USD"/g)).toHaveLength(2);
    expect(main).not.toMatch(/account\.code==="4000"&&account\.currency==="USD"/);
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
    expect(app).toContain('registerPlugin<MyfinSmokeMarker>("MyfinSmokeMarker")');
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
    expect(keystore).toContain("nativeSmokeMarker.emit({ message })");
    expect(keystore).not.toContain("console.info(");
    expect(plugin).not.toContain('Log.i(TAG, message)');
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
