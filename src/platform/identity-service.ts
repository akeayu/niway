import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  AuthenticatedSession, EmailVerificationRequest, LoginRequest, PublicProfile,
  RecoveryCompleteRequest, RecoveryStartRequest, RegisterRequest, RegistrationChallenge,
  SessionGrant
} from "./backend-contracts.js";

export interface IdentityUser {
  readonly userId: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly displayName: string;
  readonly phoneE164: string | null;
  readonly locale: "am-ET" | "en-ET";
  readonly accountKind: "personal" | "organization";
  readonly emailVerifiedAt: string | null;
  readonly createdAt: string;
}
export interface IdentityChallenge {
  readonly challengeId: string;
  readonly userId: string;
  readonly purpose: "email_verification" | "account_recovery";
  readonly codeHash: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly consumedAt: string | null;
}
export interface IdentityRepository {
  findByEmail(email: string): Promise<IdentityUser | null>;
  findById(userId: string): Promise<IdentityUser | null>;
  createUnverified(input: Omit<IdentityUser, "emailVerifiedAt"> & { readonly idempotencyKey: string }): Promise<IdentityUser>;
  markEmailVerified(userId: string, verifiedAt: string): Promise<IdentityUser>;
  updatePasswordHash(userId: string, passwordHash: string): Promise<void>;
  updateProfile(userId: string, input: Partial<Pick<PublicProfile, "displayName" | "phoneE164" | "locale">>): Promise<IdentityUser>;
}
export interface IdentityChallengeRepository {
  create(input: Omit<IdentityChallenge, "attempts" | "consumedAt">): Promise<void>;
  find(challengeId: string): Promise<IdentityChallenge | null>;
  recordFailedAttempt(challengeId: string): Promise<void>;
  consume(challengeId: string, consumedAt: string): Promise<boolean>;
}
export interface PasswordHasher {
  /** Production implementation must use Argon2id with reviewed parameters. */
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}
export interface IdentitySessionService {
  issue(user: IdentityUser, deviceId: string): Promise<SessionGrant>;
  refresh(refreshToken: string): Promise<SessionGrant>;
  revoke(userId: string, sessionId: string): Promise<void>;
  revokeAll(userId: string): Promise<void>;
  authenticate(accessToken: string): Promise<{ readonly userId: string; readonly sessionId: string; readonly organizationIds: readonly string[] }>;
}
export interface IdentityDelivery {
  sendVerification(email: string, code: string, expiresAt: string): Promise<void>;
  sendRecovery(email: string, code: string, expiresAt: string): Promise<void>;
}
export interface IdentityRateLimiter {
  assertAllowed(key: string, operation: "register" | "login" | "verify" | "recovery"): Promise<void>;
}
export interface OrganizationProvisioner {
  createForOwner(user: IdentityUser, input: NonNullable<RegisterRequest["organization"]>): Promise<void>;
}
const nowIso = () => new Date().toISOString();
const randomCode = () => randomBytes(4).readUInt32BE(0).toString().padStart(10, "0").slice(-6);
const digest = (challengeId: string, code: string, pepper: string) => createHmac("sha256", pepper).update(challengeId + ":" + code).digest("hex");
const maskedEmail = (email: string) => {
  const [local, domain] = email.split("@");
  return (local!.slice(0, 1) + "***@" + domain);
};
const toPublicProfile = (user: IdentityUser): PublicProfile => ({
  userId: user.userId, email: user.email, displayName: user.displayName,
  phoneE164: user.phoneE164, locale: user.locale, accountKind: user.accountKind, createdAt: user.createdAt
});
function sameHash(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
function validatePassword(password: string): void {
  if (password.length < 10 || password.length > 128 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error("Password must be 10–128 characters and contain letters and numbers.");
  }
}
function validateEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("A valid email address is required.");
  return email;
}

/** Identity use cases. All persistence, password hashing, mail delivery and token issuance are injected ports. */
export class IdentityApplicationService {
  constructor(
    private readonly users: IdentityRepository,
    private readonly challenges: IdentityChallengeRepository,
    private readonly passwords: PasswordHasher,
    private readonly sessions: IdentitySessionService,
    private readonly delivery: IdentityDelivery,
    private readonly limiter: IdentityRateLimiter,
    private readonly organizations: OrganizationProvisioner,
    private readonly challengeTtlMs = 10 * 60 * 1000,
    private readonly challengePepper = randomBytes(32).toString("hex")
  ) {}

  async register(input: RegisterRequest): Promise<RegistrationChallenge> {
    const email = validateEmail(input.email);
    await this.limiter.assertAllowed(email, "register");
    validatePassword(input.password);
    const displayName = input.displayName.trim();
    if (displayName.length < 2 || displayName.length > 100) throw new Error("Display name must contain 2–100 characters.");
    if (input.accountKind === "organization" && (!input.organization?.legalName.trim() || !input.organization.displayName.trim())) {
      throw new Error("Organization legal and display names are required.");
    }
    if (await this.users.findByEmail(email)) throw new Error("Registration could not be completed. Sign in or use account recovery.");
    const passwordHash = await this.passwords.hash(input.password);
    const user = await this.users.createUnverified({
      userId: randomBytes(16).toString("hex"), email, passwordHash, displayName,
      phoneE164: null, locale: input.locale, accountKind: input.accountKind,
      createdAt: nowIso(), idempotencyKey: input.idempotencyKey
    });
    if (user.accountKind === "organization") await this.organizations.createForOwner(user, input.organization!);
    const challengeId = randomBytes(24).toString("base64url");
    const code = randomCode();
    const expiresAt = new Date(Date.now() + this.challengeTtlMs).toISOString();
    await this.challenges.create({ challengeId, userId: user.userId, purpose: "email_verification", codeHash: digest(challengeId, code, this.challengePepper), expiresAt });
    await this.delivery.sendVerification(email, code, expiresAt);
    return { challengeId, maskedDestination: maskedEmail(email), expiresAt };
  }

  async verifyEmail(input: EmailVerificationRequest, deviceId: string): Promise<AuthenticatedSession> {
    await this.limiter.assertAllowed(input.challengeId, "verify");
    const challenge = await this.challenges.find(input.challengeId);
    const user = challenge ? await this.users.findById(challenge.userId) : null;
    if (!challenge || !user || challenge.purpose !== "email_verification" || challenge.consumedAt ||
        Date.parse(challenge.expiresAt) <= Date.now() || challenge.attempts >= 5) {
      throw new Error("Verification challenge is invalid or expired.");
    }
    if (!sameHash(challenge.codeHash, digest(challenge.challengeId, input.oneTimeCode.trim(), this.challengePepper))) {
      await this.challenges.recordFailedAttempt(challenge.challengeId);
      throw new Error("Verification challenge is invalid or expired.");
    }
    if (!await this.challenges.consume(challenge.challengeId, nowIso())) throw new Error("Verification challenge is invalid or expired.");
    const verified = await this.users.markEmailVerified(user.userId, nowIso());
    const session = await this.sessions.issue(verified, deviceId);
    return { profile: toPublicProfile(verified), session };
  }

  async login(input: LoginRequest): Promise<AuthenticatedSession> {
    const email = validateEmail(input.email);
    await this.limiter.assertAllowed(email, "login");
    const user = await this.users.findByEmail(email);
    const valid = user ? await this.passwords.verify(user.passwordHash, input.password) : false;
    if (!user || !valid || !user.emailVerifiedAt) throw new Error("invalid credentials");
    const session = await this.sessions.issue(user, input.deviceId);
    return { profile: toPublicProfile(user), session };
  }

  async startRecovery(input: RecoveryStartRequest): Promise<{ readonly accepted: true; readonly challengeId: string }> {
    const email = validateEmail(input.email);
    await this.limiter.assertAllowed(email, "recovery");
    const challengeId = randomBytes(24).toString("base64url");
    const user = await this.users.findByEmail(email);
    if (user && user.emailVerifiedAt) {
      const code = randomCode();
      const expiresAt = new Date(Date.now() + this.challengeTtlMs).toISOString();
      await this.challenges.create({ challengeId, userId: user.userId, purpose: "account_recovery", codeHash: digest(challengeId, code, this.challengePepper), expiresAt });
      await this.delivery.sendRecovery(email, code, expiresAt);
    }
    return { accepted: true, challengeId };
  }

  async completeRecovery(input: RecoveryCompleteRequest): Promise<{ readonly completed: true }> {
    await this.limiter.assertAllowed(input.challengeId, "recovery");
    validatePassword(input.newPassword);
    const challenge = await this.challenges.find(input.challengeId);
    if (!challenge || challenge.purpose !== "account_recovery" || challenge.consumedAt ||
        Date.parse(challenge.expiresAt) <= Date.now() || challenge.attempts >= 5 ||
        !sameHash(challenge.codeHash, digest(challenge.challengeId, input.oneTimeCode.trim(), this.challengePepper))) {
      if (challenge && !challenge.consumedAt) await this.challenges.recordFailedAttempt(challenge.challengeId);
      throw new Error("Recovery challenge is invalid or expired.");
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    if (!await this.challenges.consume(challenge.challengeId, nowIso())) throw new Error("Recovery challenge is invalid or expired.");
    await this.users.updatePasswordHash(challenge.userId, passwordHash);
    await this.sessions.revokeAll(challenge.userId);
    return { completed: true };
  }

  async refresh(refreshToken: string): Promise<SessionGrant> { return this.sessions.refresh(refreshToken); }

  async logout(principal: { readonly userId: string; readonly sessionId: string }): Promise<void> {
    await this.sessions.revoke(principal.userId, principal.sessionId);
  }
  async authenticate(accessToken: string) {
    return this.sessions.authenticate(accessToken);
  }
  async getProfile(principal: { readonly userId: string }): Promise<PublicProfile> {
    const user = await this.users.findById(principal.userId);
    if (!user || !user.emailVerifiedAt) throw new Error("not found");
    return toPublicProfile(user);
  }
  async updateProfile(principal: { readonly userId: string }, input: Partial<Pick<PublicProfile, "displayName" | "phoneE164" | "locale">>): Promise<PublicProfile> {
    if (input.displayName !== undefined && (input.displayName.trim().length < 2 || input.displayName.trim().length > 100)) throw new Error("Invalid display name.");
    const user = await this.users.updateProfile(principal.userId, input);
    return toPublicProfile(user);
  }
}
