import type { SubscriptionMode, SubscriptionPlan } from "../platform/backend-contracts.js";

export const SUBSCRIPTION_CATALOG: readonly SubscriptionPlan[] = Object.freeze([
  { mode: "free", name: "Free", audience: "everyone", price: null, limits: { workspaces: 1, accounts: 3, monthlyTransactions: 100, reportHistoryMonths: 3, irokaRequests: 5, organizationMembers: 1 }, features: ["Personal finance dashboard", "Income and expense tracking", "Basic accounts and transaction history", "Essential financial summaries", "Encrypted offline finance storage", "Basic data export"] },
  { mode: "personal_pro", name: "Personal Pro", audience: "personal", price: null, limits: { workspaces: 3, accounts: 30, monthlyTransactions: null, reportHistoryMonths: null, irokaRequests: 100, organizationMembers: 1 }, features: ["Everything in Free", "Advanced budgets and savings goals", "Unlimited transaction history", "Advanced cash-flow and spending reports", "Recurring transactions and reminders", "Expanded export and backup controls", "Priority support"] },
  { mode: "business_pro", name: "Business Pro", audience: "business", price: null, limits: { workspaces: 5, accounts: 100, monthlyTransactions: null, reportHistoryMonths: null, irokaRequests: 250, organizationMembers: 10 }, features: ["Organization profile and business workspace", "Business accounts and cash-flow reporting", "Team invitations and role-based access", "Budget controls and approval-ready workflows", "Customer, supplier and category dimensions", "Business statements and exports", "Expanded IROKA business insights"] },
  { mode: "enterprise", name: "Enterprise", audience: "enterprise", price: null, limits: { workspaces: null, accounts: null, monthlyTransactions: null, reportHistoryMonths: null, irokaRequests: null, organizationMembers: null }, features: ["Everything in Business Pro", "Multi-entity organization management", "Centralized administration and policy controls", "Granular roles and access governance", "Audit and compliance reporting", "Enterprise integration and API controls", "Priority support and managed onboarding"] },
  { mode: "iroka", name: "IROKA Intelligence", audience: "optional", price: null, limits: { workspaces: null, accounts: null, monthlyTransactions: null, reportHistoryMonths: null, irokaRequests: 500, organizationMembers: null }, features: ["Optional intelligence package separate from MYFIN core", "Consent-based financial summaries and cash-flow analysis", "Budget and spending insights", "Transaction categorization proposals", "Owner-approved recommendations", "No autonomous ledger posting or money movement"] }
]);

export function getSubscriptionPlan(mode: SubscriptionMode): SubscriptionPlan {
  const plan = SUBSCRIPTION_CATALOG.find(item => item.mode === mode);
  if (!plan) throw new Error("Unknown MYFIN subscription mode.");
  return plan;
}

/** Enforce limits from server-returned entitlements; the local catalog is display metadata only. */
export function assertEntitlementAllowed(input: {
  readonly entitlements: Readonly<Record<string, { readonly enabled: boolean; readonly limit: number | null; readonly used: number }>>;
  readonly key: string;
  readonly amount?: number;
}): void {
  const entitlement = input.entitlements[input.key];
  if (!entitlement || !entitlement.enabled) throw new Error("Subscription entitlement is not enabled.");
  const amount = input.amount ?? 1;
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Entitlement usage amount must be a non-negative integer.");
  if (entitlement.limit !== null && entitlement.used + amount > entitlement.limit) {
    throw new Error("Subscription entitlement limit reached.");
  }
}
