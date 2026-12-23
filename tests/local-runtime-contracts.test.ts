import { describe, expect, it } from "vitest";
import {
  assertLocalRuntimePlatform,
  type LocalBackupFileAccess,
  type LocalDatabaseKeyProvider,
  type LocalEncryptedDatabaseProvider,
  type LocalOwnerVault,
  type MyfinLocalRuntime
} from "../src/platform/local-runtime-contracts.js";

function runtime(platform: "android" | "windows"): MyfinLocalRuntime {
  const ownerVault: LocalOwnerVault = {
    hasOwner: async () => false,
    enroll: async () => { throw new Error("not implemented in contract fixture"); },
    unlock: async () => { throw new Error("not implemented in contract fixture"); },
    currentSession: async () => null,
    lock: async () => undefined
  };
  const databaseKeys = {
    platform,
    getOrCreateSecret: async () => { throw new Error("not implemented in contract fixture"); },
    verifyDatabaseKey: async () => false,
    deleteKey: async () => undefined
  } as LocalDatabaseKeyProvider;
  const databases: LocalEncryptedDatabaseProvider = {
    platform,
    openEncryptedDatabase: async () => { throw new Error("not implemented in contract fixture"); }
  };
  const backupFiles: LocalBackupFileAccess = {
    platform,
    readBackup: async () => null,
    writeBackup: async () => false
  };
  return { platform, ownerVault, databaseKeys, databases, backupFiles };
}

describe("MYFIN local runtime contracts", () => {
  it("accepts a complete Android runtime only for Android", () => {
    expect(() => assertLocalRuntimePlatform(runtime("android"), "android")).not.toThrow();
    expect(() => assertLocalRuntimePlatform(runtime("android"), "windows")).toThrow(/incomplete or mismatched/);
  });

  it("accepts a complete Windows runtime only for Windows", () => {
    expect(() => assertLocalRuntimePlatform(runtime("windows"), "windows")).not.toThrow();
    expect(() => assertLocalRuntimePlatform(runtime("windows"), "android")).toThrow(/incomplete or mismatched/);
  });

  it("does not allow a mixed-platform adapter set", () => {
    const mixed = runtime("windows");
    Object.defineProperty(mixed.backupFiles, "platform", { value: "android" });
    expect(() => assertLocalRuntimePlatform(mixed, "windows")).toThrow(/incomplete or mismatched/);
  });
});
