import { describe, expect, it, vi } from "vitest";
import { IdentityApplicationService, type IdentityChallenge, type IdentityChallengeRepository, type IdentityRepository, type IdentityUser } from "../src/platform/identity-service.js";

class Users implements IdentityRepository {
  rows = new Map<string, IdentityUser>();
  async findByEmail(email: string) { return [...this.rows.values()].find(user => user.email === email) ?? null; }
  async findById(id: string) { return this.rows.get(id) ?? null; }
  async createUnverified(input: Omit<IdentityUser, "emailVerifiedAt"> & { idempotencyKey: string }) {
    const { idempotencyKey: _key, ...fields } = input;
    const user: IdentityUser = { ...fields, emailVerifiedAt: null };
    this.rows.set(user.userId, user);
    return user;
  }
  async markEmailVerified(id: string, verifiedAt: string) {
    const user = this.rows.get(id)!;
    const next = { ...user, emailVerifiedAt: verifiedAt }; this.rows.set(id, next); return next;
  }
  async updatePasswordHash(id: string, passwordHash: string) {
    const user = this.rows.get(id)!; this.rows.set(id, { ...user, passwordHash });
  }
  async updateProfile(id: string, input: Partial<Pick<IdentityUser, "displayName" | "phoneE164" | "locale">>) {
    const user = { ...this.rows.get(id)!, ...input }; this.rows.set(id, user); return user;
  }
}
class Challenges implements IdentityChallengeRepository {
  rows = new Map<string, IdentityChallenge>();
  async create(input: Omit<IdentityChallenge, "attempts" | "consumedAt">) { this.rows.set(input.challengeId, { ...input, attempts: 0, consumedAt: null }); }
  async find(id: string) { return this.rows.get(id) ?? null; }
  async recordFailedAttempt(id: string) { const row = this.rows.get(id)!; this.rows.set(id, { ...row, attempts: row.attempts + 1 }); }
  async consume(id: string, at: string) { const row = this.rows.get(id); if (!row || row.consumedAt) return false; this.rows.set(id, { ...row, consumedAt: at }); return true; }
}
const session = { accessToken: "a".repeat(32), accessTokenExpiresAt: "2026-12-13T08:00:00.000Z", refreshToken: "r".repeat(32), sessionId: "s1" };
function fixture() {
  const users = new Users(), challenges = new Challenges();
  const sent: { kind: string; email: string; code: string }[] = [];
  const sessions = { issue: vi.fn(async () => session), refresh: vi.fn(async () => session), revoke: vi.fn(async () => undefined), revokeAll: vi.fn(async () => undefined), authenticate: vi.fn(async () => ({ userId: "u1", sessionId: "s1", organizationIds: [] })) };
  const service = new IdentityApplicationService(users, challenges, { hash: async p => "argon2id-test:" + p, verify: async (h,p) => h === "argon2id-test:" + p }, sessions,
    { sendVerification: async (email,code) => { sent.push({ kind: "verify", email, code }); }, sendRecovery: async (email,code) => { sent.push({ kind: "recovery", email, code }); } },
    { assertAllowed: async () => undefined }, { createForOwner: async () => undefined });
  return { service, users, challenges, sent, sessions };
}
const registration = { email: "person@example.com", password: "StrongPass123", displayName: "Person", accountKind: "personal" as const, locale: "en-ET" as const, idempotencyKey: "registration-001" };

describe("MYFIN identity application service", () => {
  it("requires email verification before issuing a registration session", async () => {
    const f = fixture();
    const challenge = await f.service.register(registration);
    expect(challenge.maskedDestination).toBe("p***@example.com");
    expect(f.sessions.issue).not.toHaveBeenCalled();
    const verified = await f.service.verifyEmail({ challengeId: challenge.challengeId, oneTimeCode: f.sent[0]!.code }, "device-1");
    expect(verified.session).toEqual(session);
    expect(f.sessions.issue).toHaveBeenCalledOnce();
    expect((await f.users.findByEmail("person@example.com"))?.emailVerifiedAt).not.toBeNull();
  });
  it("does not reveal whether an email exists during recovery start", async () => {
    const f = fixture();
    const unknown = await f.service.startRecovery({ email: "missing@example.com", delivery: "email" });
    expect(unknown.accepted).toBe(true);
    expect(f.sent).toHaveLength(0);
    const registrationChallenge = await f.service.register(registration);
    await f.service.verifyEmail({ challengeId: registrationChallenge.challengeId, oneTimeCode: f.sent[0]!.code }, "device-1");
    const known = await f.service.startRecovery({ email: "person@example.com", delivery: "email" });
    expect(known.accepted).toBe(true);
    expect(f.sent).toHaveLength(2);
  });
  it("resets the server password and revokes every active session without touching local database keys", async () => {
    const f = fixture();
    const verify = await f.service.register(registration);
    await f.service.verifyEmail({ challengeId: verify.challengeId, oneTimeCode: f.sent[0]!.code }, "device-1");
    const recovery = await f.service.startRecovery({ email: "person@example.com", delivery: "email" });
    await f.service.completeRecovery({ challengeId: recovery.challengeId, oneTimeCode: f.sent[1]!.code, newPassword: "AnotherPass456" });
    const user = await f.users.findByEmail("person@example.com");
    expect(user?.passwordHash).toBe("argon2id-test:AnotherPass456");
    expect(f.sessions.revokeAll).toHaveBeenCalledWith(user?.userId);
  });
});
