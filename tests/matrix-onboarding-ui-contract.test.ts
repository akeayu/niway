import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

const readRepoFile = (path: string) => readFile(new URL("../" + path, import.meta.url), "utf8");

describe("MYFIN matrix onboarding and owner registration UI contract", () => {
  it("shows the first-install welcome/tutorial before owner registration", async () => {
    const html = await readRepoFile("app/index.html");
    const main = await readRepoFile("app/main.ts");
    expect(html).toContain('id="welcomeTutorial"');
    expect(html).toContain('id="onboardingContinue"');
    expect(html).toContain('id="onboardingLocale"');
    expect(main).toContain('myfin:onboarding:tutorial:v2');
    expect(main).toContain('$("welcomeTutorial").hidden=hasOwner||acceptanceMode||tutorialSeen');
  });

  it("renders the complete owner profile form and password visibility controls", async () => {
    const html = await readRepoFile("app/index.html");
    for (const id of ["ownerFirstName", "ownerFatherName", "ownerLastName", "ownerEmail", "ownerPhone", "ownerSex", "ownerBirthCalendar", "ownerBirthYear", "ownerBirthMonth", "ownerBirthDay", "ownerEnrollCredential", "ownerEnrollConfirm"]) {
      expect(html, id).toContain('id="' + id + '"');
    }
    expect(html).toContain('data-password-toggle="ownerEnrollCredential"');
    expect(html).toContain('data-password-toggle="ownerEnrollConfirm"');
    expect(html).toContain('data-password-toggle="ownerUnlockCredential"');
    expect(html).toContain("የይለፍ ቃል");
    expect(html).not.toContain("የአካባቢ ይለፍ ቃል");
  });

  it("locks the product to the black Matrix theme and hides the lock button from the interface", async () => {
    const html = await readRepoFile("app/index.html");
    const main = await readRepoFile("app/main.ts");
    expect(html).toContain('data-theme="matrix"');
    expect(html).toContain(".matrix-visual");
    expect(html).toContain("class=\"sidebar\"");
    expect(html).toContain("class=\"app-footer\"");
    expect(html).toContain("class=\"matrix-ambient\"");
    expect(html).toContain("class=\"neon-wordmark\"");
    expect(html).toContain("class=\"header-neon-tag\"");
    expect(html).toContain("class=\"welcome-kicker\"");
    expect(html).toContain(".matrix-cube");
    expect(html).toContain("#ownerLockButton{display:none!important}");
    expect(html).not.toContain('<option value="light">Light');
    expect(main).toContain('document.documentElement.dataset.theme="matrix"');
    expect(main).not.toContain('new Intl.DateTimeFormat("am-ET",{dateStyle:"full"})');
    expect(main).toContain("formatEthiopianDate(ethiopianToday");
  });
});
