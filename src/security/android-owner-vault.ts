import { registerPlugin } from "@capacitor/core";
import type { LocalOwnerEnrollment, LocalOwnerSession, LocalOwnerUnlock, LocalOwnerVault } from "../platform/local-runtime-contracts.js";

export interface NativeOwnerVaultPort {
  hasOwner(): Promise<{ hasOwner: boolean }>;
  enroll(options: { displayName: string; locale: "am" | "en"; credential: string }): Promise<LocalOwnerSession>;
  unlock(options: { credential: string }): Promise<LocalOwnerSession>;
  hasPin(): Promise<{ hasPin: boolean }>;
  setPin(options: { pin: string }): Promise<void>;
  unlockWithPin(options: { pin: string }): Promise<LocalOwnerSession>;
  biometricStatus(): Promise<{ enabled: boolean; available: boolean }>;
  enableBiometric(): Promise<void>;
  unlockWithBiometric(): Promise<LocalOwnerSession>;
  disableBiometric(): Promise<void>;
  currentSession(): Promise<{ session: LocalOwnerSession | null }>;
  isUnlocked(): Promise<{ unlocked: boolean }>;
  lock(): Promise<{ locked: boolean }>;
  recordAcceptanceMarker(options: { marker: string }): Promise<void>;
}
const nativeOwnerVault = registerPlugin<NativeOwnerVaultPort>("MyfinOwnerVault");

/** Thin typed bridge; credentials are passed directly to native code and never persisted in JS. */
export class AndroidLocalOwnerVault implements LocalOwnerVault {
  constructor(private readonly native: NativeOwnerVaultPort = nativeOwnerVault) {}

  async hasOwner(): Promise<boolean> {
    const result = await this.native.hasOwner();
    if (typeof result.hasOwner !== "boolean") throw new Error("MYFIN native owner-vault returned an invalid state.");
    return result.hasOwner;
  }

  async enroll(input: LocalOwnerEnrollment): Promise<LocalOwnerSession> {
    const session = await this.native.enroll({
      displayName: input.displayName,
      locale: input.locale,
      credential: input.unlockCredential
    });
    return this.validateSession(session);
  }

  async unlock(input: LocalOwnerUnlock): Promise<LocalOwnerSession> {
    const session = await this.native.unlock({ credential: input.unlockCredential });
    const validated = this.validateSession(session);
    if (input.ownerId && validated.owner.ownerId !== input.ownerId) {
      await this.lock();
      throw new Error("The MYFIN owner profile does not match this unlock request.");
    }
    return validated;
  }

  async hasPin(): Promise<boolean> { return (await this.native.hasPin()).hasPin === true; }

  async setPin(pin: string): Promise<void> { await this.native.setPin({ pin }); }

  async unlockWithPin(pin: string): Promise<LocalOwnerSession> {
    return this.validateSession(await this.native.unlockWithPin({ pin }));
  }

  async biometricStatus(): Promise<{enabled:boolean;available:boolean}> { return this.native.biometricStatus(); }
  async enableBiometric(): Promise<void> { await this.native.enableBiometric(); }
  async unlockWithBiometric(): Promise<LocalOwnerSession> { return this.validateSession(await this.native.unlockWithBiometric()); }
  async disableBiometric(): Promise<void> { await this.native.disableBiometric(); }

  async currentSession(): Promise<LocalOwnerSession | null> {
    const state = await this.native.currentSession();
    return state.session ? this.validateSession(state.session) : null;
  }

  async lock(): Promise<void> {
    const result = await this.native.lock();
    if (result.locked !== true) throw new Error("MYFIN did not confirm the local owner lock.");
  }

  async recordAcceptanceMarker(marker: string): Promise<void> {
    await this.native.recordAcceptanceMarker({ marker });
  }

  async isUnlocked(): Promise<boolean> {
    return (await this.native.isUnlocked()).unlocked === true;
  }

  private validateSession(session: LocalOwnerSession): LocalOwnerSession {
    if (!session?.owner?.ownerId || !session.owner.displayName ||
        (session.owner.locale !== "am" && session.owner.locale !== "en") ||
        !session.issuedAt || !session.expiresAt) {
      throw new Error("MYFIN native owner-vault returned an invalid session.");
    }
    return session;
  }
}
