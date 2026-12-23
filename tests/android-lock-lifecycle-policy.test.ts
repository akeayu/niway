import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

describe("Android owner-vault lifecycle policy", () => {
  it("does not treat transient WebView visibility or pagehide events as an immediate lock request", async () => {
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    expect(app).toContain('document.addEventListener("visibilitychange"');
    expect(app).not.toContain('window.addEventListener("pagehide"');
    const visibilityHandler = app.match(/document\.addEventListener\("visibilitychange",\(\)=>\{([\s\S]*?)\}\);/);
    expect(visibilityHandler?.[1]).toContain("localOwnerVault.isUnlocked()");
    expect(visibilityHandler?.[1]).not.toContain("document.visibilityState===\"hidden\"");
  });

  it("locks only after the Activity leaves the foreground, not on transient pause", async () => {
    const patcher = await readFile(new URL("../scripts/patch-android-manifest.mjs", import.meta.url), "utf8");
    expect(patcher).toContain('const lifecycleCall = name === "onStop" || name === "onDestroy"');
    expect(patcher).toContain("MyfinOwnerVaultPlugin.scheduleLifecycleLock();");
    expect(patcher).toContain("MyfinOwnerVaultPlugin.cancelLifecycleLock();");
    expect(patcher).not.toContain("MyfinOwnerVaultPlugin.lockForLifecycle();");
    const native = await readFile(new URL("../native/android/MyfinOwnerVaultPlugin.java", import.meta.url), "utf8");
    expect(native).toContain("LIFECYCLE_LOCK_GRACE_MS = 5L * 60L * 1000L");
  });

  it("translates form attributes and security settings into Amharic", async () => {
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8");
    expect(app).toContain('"Language":"ቋንቋ"');
    expect(app).toContain('document.querySelectorAll<HTMLElement>("[placeholder],[title],[aria-label],[alt]")');
    expect(app).toContain('$("authTitle").textContent = localize(');
    expect(app).toContain('"Create your MYFIN account":"የMYFIN መለያዎን ይፍጠሩ"');
    expect(html).toContain('id="setPinForm"');
    expect(html).toContain('id="biometricSettingsButton"');
  });

  it("creates personal accounts first and removes organization-at-signup controls", async () => {
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8");
    expect(app).toContain('accountKind:"personal" as const');
    expect(app).not.toContain('registerKind');
    expect(html).not.toContain('id="registerKind"');
    expect(html).toContain("Every new user starts with a personal account.");
  });

  it("locks only after five minutes without foreground interaction", async () => {
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    expect(app).toContain("LOCAL_IDLE_LOCK_MS=5*60*1000");
    for (const eventName of ["pointerdown","keydown","input","touchstart","scroll"]) expect(app).toContain('"'+eventName+'"');
    expect(app).toContain("localLastActivityAt=Date.now()");
    expect(app).toContain("Date.now()-localLastActivityAt>=LOCAL_IDLE_LOCK_MS");
  });

  it("keeps native session expiry independent from the one-minute health poll", async () => {
    const native = await readFile(new URL("../native/android/MyfinOwnerVaultPlugin.java", import.meta.url), "utf8");
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    expect(native).toContain("12L*60L*60L*1000L");
    expect(app).toContain("},60000);");
    expect(app).toContain("if(!unlocked)void lockLocalWorkspace()");
  });
});
