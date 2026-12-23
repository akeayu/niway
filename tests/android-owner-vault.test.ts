import { describe, expect, it, vi } from "vitest";
import { AndroidLocalOwnerVault, type NativeOwnerVaultPort } from "../src/security/android-owner-vault.js";
import type { LocalOwnerSession } from "../src/platform/local-runtime-contracts.js";

const active: LocalOwnerSession = {
  owner: { ownerId: "owner-1", displayName: "Local Owner", locale: "en", createdAt: "2026-12-14T00:00:00.000Z" },
  issuedAt: "2026-12-14T00:00:00.000Z",
  expiresAt: "2026-12-14T12:00:00.000Z"
};
function fake(): NativeOwnerVaultPort {
  return {
    hasOwner: vi.fn(async () => ({ hasOwner: false })),
    enroll: vi.fn(async () => active),
    unlock: vi.fn(async () => active),
    hasPin: vi.fn(async () => ({ hasPin: false })),
    setPin: vi.fn(async () => undefined),
    unlockWithPin: vi.fn(async () => active),
    biometricStatus: vi.fn(async () => ({ enabled: false, available: true })),
    enableBiometric: vi.fn(async () => undefined),
    unlockWithBiometric: vi.fn(async () => active),
    disableBiometric: vi.fn(async () => undefined),
    currentSession: vi.fn(async () => ({ session: active })),
    isUnlocked: vi.fn(async () => ({ unlocked: true })),
    lock: vi.fn(async () => ({ locked: true })),
    recordAcceptanceMarker: vi.fn(async () => undefined)
  };
}
describe("Android local owner bridge", () => {
  it("reports clean installation without inventing an owner", async () => {
    const native = fake();
    expect(await new AndroidLocalOwnerVault(native).hasOwner()).toBe(false);
  });
  it("passes enrollment credentials only to the native enrollment call", async () => {
    const native = fake(), vault = new AndroidLocalOwnerVault(native);
    await vault.enroll({ displayName: "Local Owner", locale: "en", unlockCredential: "strong-passphrase" });
    expect(native.enroll).toHaveBeenCalledWith({ displayName: "Local Owner", locale: "en", credential: "strong-passphrase" });
    expect(native.currentSession).not.toHaveBeenCalled();
  });
  it("passes PIN setup and unlock directly to native code",async()=>{
    const native=fake(),vault=new AndroidLocalOwnerVault(native);
    expect(await vault.hasPin()).toBe(false);
    await vault.setPin("123456");
    expect(native.setPin).toHaveBeenCalledWith({pin:"123456"});
    expect((await vault.unlockWithPin("123456")).owner.ownerId).toBe("owner-1");
  });
  it("uses native biometric state and keeps unlock session validation",async()=>{
    const native=fake(),vault=new AndroidLocalOwnerVault(native);
    expect(await vault.biometricStatus()).toEqual({enabled:false,available:true});
    await vault.enableBiometric();
    expect(native.enableBiometric).toHaveBeenCalledOnce();
    expect((await vault.unlockWithBiometric()).owner.ownerId).toBe("owner-1");
    await vault.disableBiometric();
    expect(native.disableBiometric).toHaveBeenCalledOnce();
  });
  it("rejects a wrong owner identity and immediately locks the native vault", async () => {
    const native = fake();
    await expect(new AndroidLocalOwnerVault(native).unlock({ ownerId: "different-owner", unlockCredential: "strong-passphrase" })).rejects.toThrow(/does not match/);
    expect(native.lock).toHaveBeenCalledOnce();
  });
  it("rejects an incorrect credential without creating a session", async () => {
    const native = fake();
    native.unlock = vi.fn(async () => { throw new Error("Unable to unlock MYFIN."); });
    native.currentSession = vi.fn(async () => ({ session: null }));
    native.isUnlocked = vi.fn(async () => ({ unlocked: false }));
    const vault = new AndroidLocalOwnerVault(native);
    await expect(vault.unlock({ ownerId: "", unlockCredential: "wrong-passphrase" })).rejects.toThrow(/Unable to unlock/);
    expect(await vault.currentSession()).toBeNull();
    expect(await vault.isUnlocked()).toBe(false);
  });
  it("waits for a delayed native passphrase result before returning a validated session", async () => {
    const native = fake();
    let complete: ((session: LocalOwnerSession) => void) | undefined;
    native.unlock = vi.fn(() => new Promise<LocalOwnerSession>(resolve => { complete = resolve; }));
    const vault = new AndroidLocalOwnerVault(native);
    let settled = false;
    const pending = vault.unlock({ ownerId: "", unlockCredential: "strong-passphrase" }).then(session => {
      settled = true;
      return session;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(native.unlock).toHaveBeenCalledOnce();
    complete!(active);
    await expect(pending).resolves.toEqual(active);
    expect(settled).toBe(true);
  });
  it("restores the owner session after process restart when native KDF completion is delayed", async () => {
    const native = fake();
    let unlocked = false;
    native.currentSession = vi.fn(async () => ({ session: unlocked ? active : null }));
    native.isUnlocked = vi.fn(async () => ({ unlocked }));
    let complete: ((session: LocalOwnerSession) => void) | undefined;
    native.unlock = vi.fn(() => new Promise<LocalOwnerSession>(resolve => {
      complete = session => { unlocked = true; resolve(session); };
    }));
    const vault = new AndroidLocalOwnerVault(native);

    expect(await vault.currentSession()).toBeNull();
    expect(await vault.isUnlocked()).toBe(false);

    let settled = false;
    const pending = vault.unlock({ ownerId: "", unlockCredential: "strong-passphrase" }).then(session => {
      settled = true;
      return session;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(native.unlock).toHaveBeenCalledWith({ credential: "strong-passphrase" });

    complete!(active);
    await expect(pending).resolves.toEqual(active);
    expect(settled).toBe(true);
    expect(await vault.currentSession()).toEqual(active);
    expect(await vault.isUnlocked()).toBe(true);
  });
  it("waits for a delayed native PIN result before returning a validated session", async () => {
    const native = fake();
    let complete: ((session: LocalOwnerSession) => void) | undefined;
    native.unlockWithPin = vi.fn(() => new Promise<LocalOwnerSession>(resolve => { complete = resolve; }));
    const vault = new AndroidLocalOwnerVault(native);
    let settled = false;
    const pending = vault.unlockWithPin("482913").then(session => {
      settled = true;
      return session;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(native.unlockWithPin).toHaveBeenCalledOnce();
    complete!(active);
    await expect(pending).resolves.toEqual(active);
    expect(settled).toBe(true);
  });
  it("requires unlock again after process restart and clears session on explicit lock", async () => {
    const native = fake();
    native.currentSession = vi.fn(async () => ({ session: null }));
    native.isUnlocked = vi.fn(async () => ({ unlocked: false }));
    const vault = new AndroidLocalOwnerVault(native);
    expect(await vault.currentSession()).toBeNull();
    expect(await vault.isUnlocked()).toBe(false);
    await vault.lock();
    expect(native.lock).toHaveBeenCalledOnce();
  });
});
