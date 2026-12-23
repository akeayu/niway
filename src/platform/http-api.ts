import type {
  AuthenticatedSession, EmailVerificationRequest, LoginRequest, OrganizationMember, OrganizationProfile,
  OrganizationRole, PublicProfile, RecoveryCompleteRequest, RecoveryStartRequest, RegisterRequest, SubscriptionCancellation, SubscriptionCheckout, SubscriptionMode,
  RegistrationChallenge, SessionGrant, SubscriptionPlan, SubscriptionSummary
} from "./backend-contracts.js";

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly sessionId: string;
  readonly organizationIds: readonly string[];
}
export interface MyfinBackendServices {
  register(input: RegisterRequest): Promise<RegistrationChallenge>;
  verifyEmail(input: EmailVerificationRequest, deviceId: string): Promise<AuthenticatedSession>;
  login(input: LoginRequest): Promise<AuthenticatedSession>;
  refresh(refreshToken: string): Promise<SessionGrant>;
  logout(principal: AuthenticatedPrincipal): Promise<void>;
  startRecovery(input: RecoveryStartRequest): Promise<{ readonly accepted: true; readonly challengeId: string }>;
  completeRecovery(input: RecoveryCompleteRequest): Promise<{ readonly completed: true }>;
  authenticate(accessToken: string): Promise<AuthenticatedPrincipal>;
  getProfile(principal: AuthenticatedPrincipal): Promise<PublicProfile>;
  updateProfile(principal: AuthenticatedPrincipal, input: Partial<Pick<PublicProfile, "displayName" | "phoneE164" | "locale">>): Promise<PublicProfile>;
  listOrganizations(principal: AuthenticatedPrincipal): Promise<readonly OrganizationProfile[]>;
  getOrganization(principal: AuthenticatedPrincipal, organizationId: string): Promise<OrganizationProfile>;
  updateOrganization(principal: AuthenticatedPrincipal, organizationId: string, input: Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>): Promise<OrganizationProfile>;
  listMembers(principal: AuthenticatedPrincipal, organizationId: string): Promise<readonly OrganizationMember[]>;
  inviteMember(principal: AuthenticatedPrincipal, organizationId: string, email: string, role: OrganizationRole): Promise<OrganizationMember>;
  listPlans(): Promise<readonly SubscriptionPlan[]>;
  getSubscription(principal: AuthenticatedPrincipal): Promise<SubscriptionSummary>;
  createSubscriptionCheckout(principal: AuthenticatedPrincipal, mode: SubscriptionMode): Promise<SubscriptionCheckout>;
  cancelSubscription(principal: AuthenticatedPrincipal): Promise<SubscriptionCancellation>;
}
const json = (status: number, body: unknown, requestId: string) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-request-id": requestId } });
const ok = <T>(data: T, requestId: string, status = 200) => json(status, { ok: true, data, requestId }, requestId);
const fail = (status: number, code: string, message: string, requestId: string, retryable = false) =>
  json(status, { ok: false, error: { code, message, requestId, retryable } }, requestId);
async function body<T>(request: Request): Promise<T> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw new Error("CONTENT_TYPE_REQUIRED");
  const value: unknown = await request.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_JSON_BODY");
  return value as T;
}
function bearer(request: Request): string {
  const match = /^Bearer ([A-Za-z0-9._~-]{20,8192})$/.exec(request.headers.get("authorization") ?? "");
  if (!match) throw new Error("AUTH_REQUIRED");
  return match[1]!;
}
function pathId(path: string, prefix: string, suffix = ""): string | null {
  if (!path.startsWith(prefix) || !path.endsWith(suffix)) return null;
  const raw = path.slice(prefix.length, suffix ? -suffix.length : undefined);
  if (!raw || raw.includes("/")) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
}
export function createMyfinApiHandler(services: MyfinBackendServices) {
  return async (request: Request): Promise<Response> => {
    const requestId = request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID();
    const path = new URL(request.url).pathname;
    try {
      if (request.method === "POST" && path === "/v1/auth/register") return ok(await services.register(await body<RegisterRequest>(request)), requestId, 202);
      if (request.method === "POST" && path === "/v1/auth/verify-email") {
        const input = await body<EmailVerificationRequest>(request);
        return ok(await services.verifyEmail(input, request.headers.get("x-device-id") ?? requestId), requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/login") return ok(await services.login(await body<LoginRequest>(request)), requestId);
      if (request.method === "POST" && path === "/v1/auth/refresh") {
        const input = await body<{ refreshToken: string }>(request);
        if (!input.refreshToken) return fail(400, "VALIDATION_ERROR", "Refresh token is required.", requestId);
        return ok(await services.refresh(input.refreshToken), requestId);
      }
      if (request.method === "POST" && path === "/v1/auth/recovery/start") return ok(await services.startRecovery(await body<RecoveryStartRequest>(request)), requestId, 202);
      if (request.method === "POST" && path === "/v1/auth/recovery/complete") return ok(await services.completeRecovery(await body<RecoveryCompleteRequest>(request)), requestId);

      const principal = await services.authenticate(bearer(request));
      if (request.method === "POST" && path === "/v1/auth/logout") {
        await services.logout(principal);
        return ok({ revoked: true as const }, requestId);
      }
      if (request.method === "GET" && path === "/v1/profile") return ok(await services.getProfile(principal), requestId);
      if (request.method === "PATCH" && path === "/v1/profile") return ok(await services.updateProfile(principal, await body<Partial<Pick<PublicProfile, "displayName" | "phoneE164" | "locale">>>(request)), requestId);
      if (request.method === "GET" && path === "/v1/subscriptions/catalog") return ok(await services.listPlans(), requestId);
      if (request.method === "GET" && path === "/v1/subscriptions/current") return ok(await services.getSubscription(principal), requestId);
      if (request.method === "POST" && path === "/v1/subscriptions/checkout") { const input = await body<{ mode: SubscriptionMode }>(request); return ok(await services.createSubscriptionCheckout(principal, input.mode), requestId, 201); }
      if (request.method === "POST" && path === "/v1/subscriptions/cancel") return ok(await services.cancelSubscription(principal), requestId);

      if (request.method === "GET" && path === "/v1/organizations") return ok(await services.listOrganizations(principal), requestId);

      const membersOrgId = pathId(path, "/v1/organizations/", "/members");
      if (membersOrgId && request.method === "GET") return ok(await services.listMembers(principal, membersOrgId), requestId);
      if (membersOrgId && request.method === "POST") {
        const input = await body<{ email: string; role: OrganizationRole }>(request);
        return ok(await services.inviteMember(principal, membersOrgId, input.email, input.role), requestId, 201);
      }
      const orgId = pathId(path, "/v1/organizations/");
      if (orgId && request.method === "PATCH") return ok(await services.updateOrganization(principal, orgId, await body<Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>>(request)), requestId);
      if (orgId && request.method === "GET") return ok(await services.getOrganization(principal, orgId), requestId);
      return fail(404, "ROUTE_NOT_FOUND", "The requested MYFIN API route does not exist.", requestId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
      if (message === "AUTH_REQUIRED" || /invalid credentials/i.test(message)) return fail(401, "AUTH_INVALID", "Email or password is incorrect, or the session is invalid.", requestId);
      if (message === "CONTENT_TYPE_REQUIRED" || message === "INVALID_JSON_BODY") return fail(400, message, "A valid JSON request body is required.", requestId);
      if (/expired|invalid token|revoked/i.test(message)) return fail(401, "AUTH_INVALID", "The session is invalid or expired.", requestId);
      if (/forbidden|membership|permission/i.test(message)) return fail(403, "FORBIDDEN", "You do not have permission for this organization or resource.", requestId);
      if (/not found/i.test(message)) return fail(404, "NOT_FOUND", "The requested resource was not found.", requestId);
      if (/validation|required|invalid/i.test(message)) return fail(422, "VALIDATION_ERROR", "The request did not pass validation.", requestId);
      return fail(500, "INTERNAL_ERROR", "The request could not be completed.", requestId, true);
    }
  };
}
