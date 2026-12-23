import type { SubscriptionCancellation, SubscriptionCheckout, SubscriptionMode, SubscriptionPlan, SubscriptionSummary } from "./backend-contracts.js";
import type { AuthenticatedPrincipal } from "./http-api.js";
import { SUBSCRIPTION_CATALOG, assertEntitlementAllowed, getSubscriptionPlan } from "../subscriptions/catalog.js";
export interface SubscriptionRepository {
  getCurrent(userId: string): Promise<SubscriptionSummary>;
  getPrices(): Promise<Readonly<Partial<Record<SubscriptionMode, SubscriptionPlan["price"]>>>>;
}
export interface BillingGateway {
  createCheckout(input: { readonly userId: string; readonly mode: Exclude<SubscriptionMode,"free"> }): Promise<SubscriptionCheckout>;
  cancel(input: { readonly userId: string }): Promise<SubscriptionCancellation>;
}
export class SubscriptionApplicationService {
  constructor(private readonly repository: SubscriptionRepository, private readonly billing: BillingGateway) {}
  async listPlans(): Promise<readonly SubscriptionPlan[]> {
    const prices = await this.repository.getPrices();
    return SUBSCRIPTION_CATALOG.map(plan => ({ ...plan, price: prices[plan.mode] ?? null }));
  }
  getSubscription(principal: AuthenticatedPrincipal): Promise<SubscriptionSummary> {
    return this.repository.getCurrent(principal.userId);
  }
  async createCheckout(principal: AuthenticatedPrincipal, mode: SubscriptionMode): Promise<SubscriptionCheckout> {
    if (mode === "free") throw new Error("validation: Free does not require checkout.");
    getSubscriptionPlan(mode);
    const current = await this.repository.getCurrent(principal.userId);
    if (current.mode === mode && current.status === "active") throw new Error("validation: this subscription is already active.");
    const checkout = await this.billing.createCheckout({ userId: principal.userId, mode });
    const url = new URL(checkout.checkoutUrl);
    if (url.protocol !== "https:") throw new Error("billing provider returned an unsafe checkout URL.");
    return checkout;
  }
  async cancelSubscription(principal: AuthenticatedPrincipal): Promise<SubscriptionCancellation> {
    const current = await this.repository.getCurrent(principal.userId);
    if (current.mode === "free" || current.status === "cancelled" || current.status === "expired") {
      throw new Error("validation: there is no active paid subscription to cancel.");
    }
    return this.billing.cancel({ userId: principal.userId });
  }
  async assertEntitlement(principal: AuthenticatedPrincipal, key: string, amount = 1): Promise<void> {
    const current = await this.repository.getCurrent(principal.userId);
    const entitlements = Object.fromEntries(current.entitlements.map(item => [item.key,item]));
    assertEntitlementAllowed({ entitlements, key, amount });
  }
}
