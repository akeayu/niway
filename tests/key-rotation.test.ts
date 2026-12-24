import { describe, expect, it, vi } from "vitest";
import {
  reconcilePendingMyfinKeyRotation, rotateMyfinDatabaseKey,
  type KeyVaultRotationPort, type SqliteKeyRotationPort
} from "../src/security/key-rotation.js";

function harness(initial: "old" | "new" = "old") {
  const databaseKeys = new Map<string, "old" | "new" | "unknown">([
    ["myfin_test", initial],
    ["myfin_unrelated", "old"]
  ]);
  let pending = false;
  const sqlite: SqliteKeyRotationPort = {
    rekeyDatabaseKey: vi.fn(async ({ database, oldSecret, newSecret }) => {
      const current = databaseKeys.get(database);
      if (current !== (oldSecret === "old-key" ? "old" : "new")) throw new Error("old key rejected");
      databaseKeys.set(database, newSecret === "new-key" ? "new" : "unknown");
      return { valid: true };
    }),
    verifyDatabaseKey: vi.fn(async ({ database, secret }) => ({
      valid: databaseKeys.get(database) === (secret === "old-key" ? "old" : "new")
    }))
  };
  const vault: KeyVaultRotationPort = {
    prepareDatabaseKeyRotation: vi.fn(async () => { pending = true; return { rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key" }; }),
    getPendingDatabaseKeyRotation: vi.fn(async () => pending
      ? { pending: true, rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key" }
      : { pending: false }),
    commitDatabaseKeyRotation: vi.fn(async () => { pending = false; }),
    abortDatabaseKeyRotation: vi.fn(async () => { pending = false; })
  };
  return { sqlite, vault, state: () => ({ target: databaseKeys.get("myfin_test"), unrelated: databaseKeys.get("myfin_unrelated"), pending }) };
}

describe("MYFIN two-phase SQLCipher key rotation", () => {
  it("rekeys, verifies the new secret, then commits the Keystore key", async () => {
    const h = harness();
    await expect(rotateMyfinDatabaseKey(h.sqlite, h.vault, "myfin_test")).resolves.toBe("ROTATED");
    expect(h.sqlite.rekeyDatabaseKey).toHaveBeenCalledWith({ database: "myfin_test", rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key" });
    expect(h.vault.commitDatabaseKeyRotation).toHaveBeenCalledWith("rotation-1");
    expect(h.state()).toEqual({ target: "new", unrelated: "old", pending: false });
  });

  it("changes only the named database and leaves unrelated database keys untouched", async () => {
    const h = harness();
    await expect(rotateMyfinDatabaseKey(h.sqlite, h.vault, "myfin_test")).resolves.toBe("ROTATED");
    expect(h.state()).toEqual({ target: "new", unrelated: "old", pending: false });
    expect(h.sqlite.rekeyDatabaseKey).toHaveBeenCalledTimes(1);
  });

  it("reconciles a crash after SQLCipher rekey but before key promotion", async () => {
    const h = harness("new");
    h.vault.getPendingDatabaseKeyRotation = vi.fn(async () => ({
      pending: true, rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key"
    }));
    await expect(reconcilePendingMyfinKeyRotation(h.sqlite, h.vault, "myfin_test")).resolves.toBe("RECONCILED_COMMIT");
    expect(h.vault.commitDatabaseKeyRotation).toHaveBeenCalledWith("rotation-1");
  });

  it("repairs the Capacitor secret store after a crash between SQLCipher rekey and preference update", async () => {
    const h = harness("new");
    h.vault.getPendingDatabaseKeyRotation = vi.fn(async () => ({
      pending: true, rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key"
    }));
    h.sqlite.checkEncryptionSecret = vi.fn()
      .mockImplementationOnce(async () => { throw new Error("no passphrase stored"); })
      .mockImplementation(async ({ passphrase }) => ({ result: passphrase === "new-key" }));
    await expect(reconcilePendingMyfinKeyRotation(h.sqlite, h.vault, "myfin_test")).resolves.toBe("RECONCILED_COMMIT");
    expect(h.sqlite.clearEncryptionSecret).toHaveBeenCalledOnce();
    expect(h.sqlite.setEncryptionSecret).toHaveBeenCalledWith({ passphrase: "new-key" });
    expect(h.vault.commitDatabaseKeyRotation).toHaveBeenCalledWith("rotation-1");
  });

  it("aborts a staged rotation when the old SQLCipher key remains active", async () => {
    const h = harness("old");
    h.vault.getPendingDatabaseKeyRotation = vi.fn(async () => ({
      pending: true, rotationId: "rotation-1", oldSecret: "old-key", newSecret: "new-key"
    }));
    await expect(reconcilePendingMyfinKeyRotation(h.sqlite, h.vault, "myfin_test")).resolves.toBe("RECONCILED_ABORT");
    expect(h.vault.abortDatabaseKeyRotation).toHaveBeenCalledWith("rotation-1");
  });

  it("preserves the pending journal if neither key authenticates", async () => {
    const h = harness();
    h.sqlite.rekeyDatabaseKey = vi.fn(async () => { throw new Error("native rekey interrupted"); });
    h.sqlite.verifyDatabaseKey = vi.fn(async () => ({ valid: false }));
    await expect(rotateMyfinDatabaseKey(h.sqlite, h.vault, "myfin_test")).rejects.toThrow(/unresolved/);
    expect(h.vault.abortDatabaseKeyRotation).not.toHaveBeenCalled();
    expect(h.vault.commitDatabaseKeyRotation).not.toHaveBeenCalled();
  });
});
