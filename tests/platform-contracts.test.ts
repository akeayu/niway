import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_CATALOG, assertEntitlementAllowed, getSubscriptionPlan } from "../src/subscriptions/catalog.js";

describe("MYFIN subscription catalog", () => {
  it("publishes every approved subscription mode with feature descriptions", () => {
    expect(SUBSCRIPTION_CATALOG.map(plan => plan.mode)).toEqual(["free", "personal_pro", "business_pro", "enterprise", "iroka"]);
    for (const plan of SUBSCRIPTION_CATALOG) {
      expect(plan.features.length).toBeGreaterThanOrEqual(5);
      expect(plan.price).toBeNull();
    }
  });
  it("keeps IROKA separate from MYFIN core and prohibits autonomous financial execution", () => {
    const iroka = getSubscriptionPlan("iroka");
    expect(iroka.audience).toBe("optional");
    expect(iroka.features.join(" ")).toMatch(/No autonomous ledger posting or money movement/);
  });
  it("enforces server-provided entitlement limits and rejects absent permissions", () => {
    const entitlements = {
      accounts: { enabled: true, limit: 3, used: 2 },
      reports: { enabled: false, limit: 0, used: 0 }
    };
    expect(() => assertEntitlementAllowed({ entitlements, key: "accounts" })).not.toThrow();
    expect(() => assertEntitlementAllowed({ entitlements, key: "accounts", amount: 2 })).toThrow(/limit reached/);
    expect(() => assertEntitlementAllowed({ entitlements, key: "reports" })).toThrow(/not enabled/);
    expect(() => assertEntitlementAllowed({ entitlements, key: "unknown" })).toThrow(/not enabled/);
  });
});
