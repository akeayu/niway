import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

describe("Amharic static UI localization", () => {
  it("provides an Amharic dictionary entry for every visible HTML text node containing English", async () => {
    const html = (await readFile(new URL("../app/index.html", import.meta.url), "utf8"))
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "");
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    const dictionaryKeys = new Set([...app.matchAll(/"([^"]+)":\s*"/g)].map(match => match[1] ?? ""));
    const exempt = new Set(["NIWAY","NIWAY — የገንዘብ አስተዳደር","ንዋይ · Your finances. In focus.","እንኳን ወደ NIWAY በደህና መጡ","NIWAY · ንዋይ","English","USD","EUR","GBP","ETB","0.00 ETB","SQLCipher + Android Keystore"]);
    const visibleText = [...html.matchAll(/>([^<>]+)</g)]
      .map(match => match[1]?.trim() ?? "")
      .filter(value => /[A-Za-z]{2,}/.test(value) && !exempt.has(value));
    const missing = [...new Set(visibleText)].filter(value => !dictionaryKeys.has(value));
    expect(missing).toEqual([]);
  });

  it("translates dynamic finance, profile, security and subscription messages", async () => {
    const app = await readFile(new URL("../app/main.ts", import.meta.url), "utf8");
    const dictionaryKeys = new Set([...app.matchAll(/"([^"]+)":\s*"/g)].map(match => match[1] ?? ""));
    const required = [
      "Transaction saved securely.",
      "Transaction could not be saved.",
      "Correction reversal posted. The original record remains unchanged.",
      "No posted transactions are available for this workspace.",
      "No budgets have been created in this workspace.",
      "No savings goals have been created in this workspace.",
      "Contribution (ETB)",
      "Add contribution",
      "Business workspace registered and encrypted.",
      "Business registration failed.",
      "Profile saved.",
      "Your local profile photo was saved securely.",
      "Organization profile saved.",
      "Invitation sent.",
      "Subscription status not connected",
      "Current subscription:",
      "Status:",
      "Renewal:",
      "Cancel renewal",
      "Unlocking encrypted finance data…",
      "Opening encrypted workspace…",
      "Local PIN saved securely.",
      "PIN could not be saved.",
      "Biometric unlock failed. Use your PIN or password.",
      "Your finance data stays on this device. Enter your local password to continue.",
      "Create the owner vault. Your password protects access to the encrypted local finance database.",
      "Locked · Encrypted local vault",
      "Selected NIWAY backup file has an invalid size.",
      "Enter the backup decryption key (12–128 characters).",
      "This backup belongs to a different NIWAY workspace.",
      "Encrypted personal workspace restored and verified.",
      "Use a backup key between 12 and 128 characters.",
      "The backup keys do not match.",
      "Creating authenticated encrypted backup…",
      "Encrypted NIWAY backup exported.",
      "Encrypted backup export failed.",
      "INTELLIGENCE",
      "BEYOND",
      "ACCOUNTING",
      "◈ PRIVATE FINANCIAL SYSTEM",
      "MATRIX / FINANCE OS",
      "PERSONAL FINANCE INTELLIGENCE",
      "SYS / 001"
    ];
    expect(required.filter(value => !dictionaryKeys.has(value))).toEqual([]);
  });
});
