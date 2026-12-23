import { Capacitor, registerPlugin } from "@capacitor/core";
import type { SessionGrant } from "../platform/backend-contracts.js";
import type { SecureSessionVault } from "../platform/http-client.js";

interface NativeSessionVault {
  readSession(): Promise<{ sessionJson: string | null }>;
  writeSession(options: { sessionJson: string }): Promise<void>;
  clearSession(): Promise<void>;
}
const nativeVault = registerPlugin<NativeSessionVault>("MyfinSessionVault");

function requireNativeAndroid(): void {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") {
    throw new Error("MYFIN credentials can only be persisted by the Android Keystore session vault.");
  }
}
function isSession(value: unknown): value is SessionGrant {
  if (!value || typeof value !== "object") return false;
  const session = value as Record<string, unknown>;
  return typeof session.accessToken === "string" && session.accessToken.length >= 20 &&
    typeof session.refreshToken === "string" && session.refreshToken.length >= 20 &&
    typeof session.sessionId === "string" && session.sessionId.length > 0 &&
    typeof session.accessTokenExpiresAt === "string" && Number.isFinite(Date.parse(session.accessTokenExpiresAt));
}

/** Persists only encrypted session grants under a dedicated Android Keystore AES-GCM key. */
export class AndroidSecureSessionVault implements SecureSessionVault {
  async read(): Promise<SessionGrant | null> {
    requireNativeAndroid();
    const result = await nativeVault.readSession();
    if (result.sessionJson === null) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(result.sessionJson); } catch { throw new Error("Stored MYFIN session is malformed; refusing to overwrite it."); }
    if (!isSession(parsed)) throw new Error("Stored MYFIN session failed validation; refusing to overwrite it.");
    return parsed;
  }
  async write(session: SessionGrant): Promise<void> {
    requireNativeAndroid();
    if (!isSession(session)) throw new Error("Refusing to persist an invalid MYFIN session grant.");
    await nativeVault.writeSession({ sessionJson: JSON.stringify(session) });
  }
  async clear(): Promise<void> {
    requireNativeAndroid();
    await nativeVault.clearSession();
  }
}
