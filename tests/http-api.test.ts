import { describe, expect, it, vi } from "vitest";
import { createMyfinApiHandler, type MyfinBackendServices } from "../src/platform/http-api.js";
function services(): MyfinBackendServices {
  return {
    register: vi.fn(async () => ({ challengeId: "verify-1", maskedDestination: "p***@example.com", expiresAt: "2026-12-13T07:00:00.000Z" })),
    verifyEmail: vi.fn(async () => ({ profile: { userId: "u1", email: "person@example.com", displayName: "Person", phoneE164: null, locale: "en-ET" as const, accountKind: "personal" as const, createdAt: "2026-12-13T00:00:00.000Z" }, session: { accessToken: "a".repeat(32), accessTokenExpiresAt: "2026-12-13T01:00:00.000Z", refreshToken: "r".repeat(32), sessionId: "s1" } })),
    login: vi.fn(async () => { throw new Error("invalid credentials"); }),
    refresh: vi.fn(async () => ({ accessToken: "a".repeat(32), accessTokenExpiresAt: "2026-12-13T01:00:00.000Z", refreshToken: "r".repeat(32), sessionId: "s1" })),
    logout: vi.fn(async () => undefined),
    startRecovery: vi.fn(async () => ({ accepted: true as const, challengeId: "recovery-1" })),
    completeRecovery: vi.fn(async () => ({ completed: true as const })),
    authenticate: vi.fn(async token => { if (token !== "a".repeat(32)) throw new Error("invalid token"); return { userId: "u1", sessionId: "s1", organizationIds: ["org1"] }; }),
    getProfile: vi.fn(async () => ({ userId: "u1", email: "person@example.com", displayName: "Person", phoneE164: null, locale: "en-ET" as const, accountKind: "personal" as const, createdAt: "2026-12-13T00:00:00.000Z" })),
    updateProfile: vi.fn(async (_principal, input) => ({ userId: "u1", email: "person@example.com", displayName: input.displayName ?? "Person", phoneE164: input.phoneE164 ?? null, locale: input.locale ?? "en-ET", accountKind: "personal" as const, createdAt: "2026-12-13T00:00:00.000Z" })),
    listOrganizations: vi.fn(async () => []),
    getOrganization: vi.fn(async (_principal, id) => ({ organizationId: id, legalName: "Example PLC", displayName: "Example", registrationNumber: null, countryCode: "ET", baseCurrency: "ETB", createdAt: "2026-12-13T00:00:00.000Z" })),
    updateOrganization: vi.fn(async (_principal,id,input) => ({ organizationId:id,legalName:input.legalName??"Example PLC",displayName:input.displayName??"Example",registrationNumber:input.registrationNumber??null,countryCode:"ET",baseCurrency:"ETB",createdAt:"2026-12-13T00:00:00.000Z" })),
    listMembers: vi.fn(async () => []),
    inviteMember: vi.fn(async (_principal, _id, email, role) => ({ userId: "u2", email, displayName: "Member", role, status: "invited" as const })),
    listPlans: vi.fn(async () => []),
    getSubscription: vi.fn(async () => ({ mode: "free" as const, status: "active" as const, startedAt: "2026-12-13T00:00:00.000Z", renewsAt: null, cancelAtPeriodEnd: false, entitlements: [] })),
    createSubscriptionCheckout: vi.fn(async () => ({ checkoutUrl: "https://pay.example/session", expiresAt: "2026-12-13T08:00:00.000Z" })),
    cancelSubscription: vi.fn(async () => ({ cancelAtPeriodEnd: true, effectiveAt: "2027-01-01T00:00:00.000Z" }))
  };
}
const req = (path: string, method = "GET", body?: unknown, auth = true) => new Request("https://api.myfin.invalid" + path, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(auth ? { authorization: "Bearer " + "a".repeat(32) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
describe("MYFIN HTTP API boundary", () => {
  it("starts registration and returns a verification challenge without issuing a session", async () => {
    const backend = services(), handler = createMyfinApiHandler(backend);
    const response = await handler(req("/v1/auth/register", "POST", { email: "person@example.com", password: "NotARealPassword123!", displayName: "Person", accountKind: "personal", locale: "en-ET", idempotencyKey: "registration-001" }, false));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true, data: { challengeId: "verify-1" } });
  });
  it("requires a bearer token for protected profile routes", async () => {
    const backend = services(), handler = createMyfinApiHandler(backend);
    const response = await handler(req("/v1/profile", "GET", undefined, false));
    expect(response.status).toBe(401);
    expect(backend.getProfile).not.toHaveBeenCalled();
  });
  it("passes the authenticated principal to organization access", async () => {
    const backend = services(), handler = createMyfinApiHandler(backend);
    const response = await handler(req("/v1/organizations/org1"));
    expect(response.status).toBe(200);
    expect(backend.getOrganization).toHaveBeenCalledWith({ userId: "u1", sessionId: "s1", organizationIds: ["org1"] }, "org1");
  });
  it("does not disclose credential failure details", async () => {
    const backend = services(), handler = createMyfinApiHandler(backend);
    const response = await handler(req("/v1/auth/login", "POST", { email: "person@example.com", password: "bad", deviceId: "device-1" }, false));
    const payload = await response.json();
    expect(response.status).toBe(401);
    expect(JSON.stringify(payload)).not.toContain("invalid credentials");
  });
  it("returns a non-enumerating recovery challenge receipt", async () => {
    const backend = services(), handler = createMyfinApiHandler(backend);
    const response = await handler(req("/v1/auth/recovery/start", "POST", { email: "unknown@example.com", delivery: "email" }, false));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true, data: { accepted: true, challengeId: "recovery-1" } });
  });
});
