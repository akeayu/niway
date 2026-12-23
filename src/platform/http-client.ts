import type {
  ApiResponse, AuthenticatedSession, EmailVerificationRequest, LoginRequest, MyfinApiClient,
  OrganizationMember, OrganizationProfile, OrganizationRole, PublicProfile, RecoveryCompleteRequest,
  RecoveryStartRequest, RegisterRequest, RegistrationChallenge, SessionGrant, SubscriptionCancellation, SubscriptionCheckout, SubscriptionMode, SubscriptionPlan, SubscriptionSummary
} from "./backend-contracts.js";
export interface SecureSessionVault { read(): Promise<SessionGrant | null>; write(session: SessionGrant): Promise<void>; clear(): Promise<void>; }
export type FetchPort = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export class HttpMyfinApiClient implements MyfinApiClient {
  private readonly baseUrl: URL;
  constructor(baseUrl: string, private readonly vault: SecureSessionVault, private readonly fetcher: FetchPort = fetch) {
    this.baseUrl = new URL(baseUrl);
    const local = this.baseUrl.hostname === "localhost" || this.baseUrl.hostname === "127.0.0.1";
    if (this.baseUrl.protocol !== "https:" && !local) throw new Error("MYFIN API must use HTTPS.");
    if (this.baseUrl.username || this.baseUrl.password || this.baseUrl.search || this.baseUrl.hash) throw new Error("MYFIN API base URL must not contain credentials, query or fragment.");
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/$/, "");
  }
  private async call<T>(path: string, init: RequestInit = {}, authenticated = false): Promise<ApiResponse<T>> {
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    headers.set("x-request-id", globalThis.crypto.randomUUID());
    if (init.body !== undefined) headers.set("content-type", "application/json");
    if (authenticated) {
      const session = await this.vault.read();
      if (!session?.accessToken) throw new Error("MYFIN session is unavailable; sign in again.");
      headers.set("authorization", "Bearer " + session.accessToken);
    }
    const url = new URL(this.baseUrl.toString().replace(/\/$/, "") + path);
    const response = await this.fetcher(url, { ...init, headers, cache: "no-store", redirect: "error" });
    const payload = await response.json() as ApiResponse<T>;
    if (!payload || typeof payload !== "object" || !("ok" in payload)) throw new Error("MYFIN API returned an invalid response envelope.");
    if (!response.ok || !payload.ok) {
      if (!payload.ok) return payload;
      throw new Error("MYFIN API HTTP " + response.status);
    }
    return payload;
  }
  private async saveGrant<T extends { readonly session: SessionGrant }>(result: ApiResponse<T>): Promise<ApiResponse<T>> {
    if (result.ok) await this.vault.write(result.data.session);
    return result;
  }
  register(input: RegisterRequest): Promise<ApiResponse<RegistrationChallenge>> {
    return this.call("/v1/auth/register", { method: "POST", body: JSON.stringify(input) });
  }
  async verifyEmail(input: EmailVerificationRequest): Promise<ApiResponse<AuthenticatedSession>> {
    return this.saveGrant(await this.call("/v1/auth/verify-email", { method: "POST", body: JSON.stringify(input), headers: { "x-device-id": globalThis.crypto.randomUUID() } }));
  }
  async login(input: LoginRequest): Promise<ApiResponse<AuthenticatedSession>> {
    return this.saveGrant(await this.call("/v1/auth/login", { method: "POST", body: JSON.stringify(input) }));
  }
  async refresh(refreshToken: string): Promise<ApiResponse<SessionGrant>> {
    const result = await this.call<SessionGrant>("/v1/auth/refresh", { method: "POST", body: JSON.stringify({ refreshToken }) });
    if (result.ok) await this.vault.write(result.data);
    return result;
  }
  async logout(sessionId: string): Promise<ApiResponse<{ readonly revoked: true }>> {
    try { return await this.call("/v1/auth/logout", { method: "POST", body: JSON.stringify({ sessionId }) }, true); }
    finally { await this.vault.clear(); }
  }
  startRecovery(input: RecoveryStartRequest): Promise<ApiResponse<{ readonly accepted: true; readonly challengeId: string }>> {
    return this.call("/v1/auth/recovery/start", { method: "POST", body: JSON.stringify(input) });
  }
  completeRecovery(input: RecoveryCompleteRequest): Promise<ApiResponse<{ readonly completed: true }>> {
    return this.call("/v1/auth/recovery/complete", { method: "POST", body: JSON.stringify(input) });
  }
  getProfile(): Promise<ApiResponse<PublicProfile>> { return this.call("/v1/profile", {}, true); }
  updateProfile(input: Partial<Pick<PublicProfile, "displayName" | "phoneE164" | "locale">>): Promise<ApiResponse<PublicProfile>> {
    return this.call("/v1/profile", { method: "PATCH", body: JSON.stringify(input) }, true);
  }
  listOrganizations(): Promise<ApiResponse<readonly OrganizationProfile[]>> { return this.call("/v1/organizations", {}, true); }
  getOrganization(id: string): Promise<ApiResponse<OrganizationProfile>> { return this.call("/v1/organizations/" + encodeURIComponent(id), {}, true); }
  updateOrganization(id: string, input: Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>): Promise<ApiResponse<OrganizationProfile>> { return this.call("/v1/organizations/" + encodeURIComponent(id), { method:"PATCH", body:JSON.stringify(input) }, true); }
  listOrganizationMembers(id: string): Promise<ApiResponse<readonly OrganizationMember[]>> { return this.call("/v1/organizations/" + encodeURIComponent(id) + "/members", {}, true); }
  inviteOrganizationMember(id: string, email: string, role: OrganizationRole): Promise<ApiResponse<OrganizationMember>> {
    return this.call("/v1/organizations/" + encodeURIComponent(id) + "/members", { method: "POST", body: JSON.stringify({ email, role }) }, true);
  }
  listSubscriptionPlans(): Promise<ApiResponse<readonly SubscriptionPlan[]>> { return this.call("/v1/subscriptions/catalog"); }
  getSubscription(): Promise<ApiResponse<SubscriptionSummary>> { return this.call("/v1/subscriptions/current", {}, true); }
  createSubscriptionCheckout(mode: SubscriptionMode): Promise<ApiResponse<SubscriptionCheckout>> { return this.call("/v1/subscriptions/checkout", { method: "POST", body: JSON.stringify({ mode }) }, true); }
  cancelSubscription(): Promise<ApiResponse<SubscriptionCancellation>> { return this.call("/v1/subscriptions/cancel", { method: "POST", body: JSON.stringify({}) }, true); }
}
