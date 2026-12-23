import { describe, expect, it, vi } from "vitest";
import { SubscriptionApplicationService, type BillingGateway, type SubscriptionRepository } from "../src/platform/subscription-service.js";
import type { SubscriptionSummary } from "../src/platform/backend-contracts.js";
const principal={userId:"user-1",sessionId:"session-1",organizationIds:[]};
const free:SubscriptionSummary={mode:"free",status:"active",startedAt:"2026-12-01T00:00:00.000Z",renewsAt:null,cancelAtPeriodEnd:false,entitlements:[{key:"accounts",enabled:true,limit:3,used:1}]};
function fixture() {
  let current=free;
  const repository:SubscriptionRepository={getCurrent:vi.fn(async()=>current),getPrices:vi.fn(async()=>({personal_pro:{amountMinor:"1000",currency:"ETB",interval:"month" as const}}))};
  const billing:BillingGateway={createCheckout:vi.fn(async()=>({checkoutUrl:"https://billing.example/checkout/1",expiresAt:"2026-12-13T08:00:00.000Z"})),cancel:vi.fn(async()=>({cancelAtPeriodEnd:true,effectiveAt:"2027-01-01T00:00:00.000Z"}))};
  return {service:new SubscriptionApplicationService(repository,billing),repository,billing,setCurrent:(value:SubscriptionSummary)=>{current=value;}};
}
describe("MYFIN subscription service",()=>{
  it("loads feature catalog and prices only from the billing repository",async()=>{
    const f=fixture(),plans=await f.service.listPlans();
    expect(plans.map(p=>p.mode)).toEqual(["free","personal_pro","business_pro","enterprise","iroka"]);
    expect(plans.find(p=>p.mode==="personal_pro")?.price?.amountMinor).toBe("1000");
    expect(plans.find(p=>p.mode==="business_pro")?.price).toBeNull();
  });
  it("creates secure checkout sessions and rejects unsafe or free checkout",async()=>{
    const f=fixture();
    await expect(f.service.createCheckout(principal,"free")).rejects.toThrow(/Free/);
    expect((await f.service.createCheckout(principal,"personal_pro")).checkoutUrl).toMatch(/^https:/);
  });
  it("cancels only an active paid subscription",async()=>{
    const f=fixture();
    await expect(f.service.cancelSubscription(principal)).rejects.toThrow(/no active paid/i);
    f.setCurrent({...free,mode:"personal_pro"});
    expect(await f.service.cancelSubscription(principal)).toMatchObject({cancelAtPeriodEnd:true});
  });
  it("enforces server-sourced entitlement usage",async()=>{
    const f=fixture();
    await expect(f.service.assertEntitlement(principal,"accounts",3)).rejects.toThrow(/limit reached/);
    await expect(f.service.assertEntitlement(principal,"unknown")).rejects.toThrow(/not enabled/);
  });
});
