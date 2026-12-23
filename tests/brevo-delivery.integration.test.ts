import { afterEach, describe, expect, it, vi } from "vitest";
import { BrevoIdentityDelivery } from "../src/platform/postgres-runtime.js";

describe("Brevo HTTPS identity delivery",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it("checks provider credentials and sends verification and recovery messages",async()=>{
    const calls:{url:string;init:RequestInit}[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:URL|string|Request,init?:RequestInit)=>{
      calls.push({url:String(input),init:init??{}});
      return new Response(null,{status:200});
    }));
    const delivery=new BrevoIdentityDelivery({apiKey:"test-brevo-api-key",from:"no-reply@myfin.test",senderName:"MYFIN"});
    await delivery.verify();
    await delivery.sendVerification("owner@myfin.test","123456","2026-12-14T00:10:00.000Z");
    await delivery.sendRecovery("owner@myfin.test","654321","2026-12-14T00:20:00.000Z");
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe("https://api.brevo.com/v3/account");
    expect((calls[0]!.init.headers as Record<string,string>)["api-key"]).toBe("test-brevo-api-key");
    expect(calls[1]!.url).toBe("https://api.brevo.com/v3/smtp/email");
    const verification=JSON.parse(String(calls[1]!.init.body));
    expect(verification.to).toEqual([{email:"owner@myfin.test"}]);
    expect(verification.subject).toBe("Verify your MYFIN account");
    expect(verification.textContent).toContain("123456");
    const recovery=JSON.parse(String(calls[2]!.init.body));
    expect(recovery.subject).toBe("MYFIN account recovery");
    expect(recovery.textContent).toContain("654321");
  });
  it("fails closed when the provider rejects authentication or delivery",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(null,{status:401})));
    const delivery=new BrevoIdentityDelivery({apiKey:"invalid",from:"no-reply@myfin.test"});
    await expect(delivery.verify()).rejects.toThrow("HTTP 401");
  });
  it("rejects an invalid sender address",()=>{
    expect(()=>new BrevoIdentityDelivery({apiKey:"test-key",from:"not-an-email"})).toThrow(/valid verified sender/i);
  });
});
