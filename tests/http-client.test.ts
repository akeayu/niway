import { describe, expect, it, vi } from "vitest";
import { HttpMyfinApiClient, type SecureSessionVault, type FetchPort } from "../src/platform/http-client.js";
import type { SessionGrant } from "../src/platform/backend-contracts.js";
const grant: SessionGrant = { accessToken: "access-token", accessTokenExpiresAt: "2026-12-13T07:00:00.000Z", refreshToken: "refresh-token", sessionId: "session-1" };
class MemoryVault implements SecureSessionVault {
  value: SessionGrant | null = null;
  async read() { return this.value; }
  async write(value: SessionGrant) { this.value = value; }
  async clear() { this.value = null; }
}
const envelope = <T>(data: T) => new Response(JSON.stringify({ ok: true, data, requestId: "req-1" }), { status: 200, headers: { "content-type": "application/json" } });
describe("MYFIN HTTP client", () => {
  it("requires HTTPS except for loopback development endpoints", () => {
    expect(() => new HttpMyfinApiClient("http://api.example.com", new MemoryVault())).toThrow(/HTTPS/);
    expect(() => new HttpMyfinApiClient("http://127.0.0.1:8080", new MemoryVault())).not.toThrow();
  });
  it("stores a session only after email verification", async () => {
    const vault = new MemoryVault();
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls++;
      return calls === 1
        ? envelope({ challengeId: "verify-1", maskedDestination: "a***@example.com", expiresAt: "2026-12-13T07:00:00.000Z" })
        : envelope({ profile: { userId: "u1" }, session: grant });
    });
    const client = new HttpMyfinApiClient("https://api.example.com", vault, fetcher);
    const registration = await client.register({ email: "a@example.com", password: "strong-password", displayName: "A", accountKind: "personal", locale: "en-ET", idempotencyKey: "registration-001" });
    expect(registration.ok).toBe(true);
    expect(vault.value).toBeNull();
    const verified = await client.verifyEmail({ challengeId: "verify-1", oneTimeCode: "123456" });
    expect(verified.ok).toBe(true);
    expect(vault.value).toEqual(grant);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("requires a session for protected endpoints and clears it after logout", async () => {
    const vault = new MemoryVault();
    let capturedInit: RequestInit | undefined;
    const fetcher: FetchPort = async (_input, init) => { capturedInit = init; return envelope({ revoked: true as const }); };
    const client = new HttpMyfinApiClient("https://api.example.com", vault, fetcher);
    await expect(client.getProfile()).rejects.toThrow(/sign in again/);
    vault.value = grant;
    await client.logout(grant.sessionId);
    expect(vault.value).toBeNull();
    expect(new Headers(capturedInit?.headers).get("authorization")).toBe("Bearer access-token");
  });
});
