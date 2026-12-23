import { describe, expect, it, vi } from "vitest";
import { OrganizationApplicationService, type OrganizationAccessRepository } from "../src/platform/organization-service.js";
const owner={userId:"owner-1",sessionId:"s1",organizationIds:["org-1"]};
const viewer={userId:"viewer-1",sessionId:"s2",organizationIds:["org-1"]};
function fixture() {
  const repository:OrganizationAccessRepository={
    findMembership:vi.fn(async(userId)=>({role:userId==="owner-1"?"owner" as const:"viewer" as const,status:"active" as const})),
    listOrganizationsForUser:vi.fn(async()=>[]),
    getOrganization:vi.fn(async id=>({organizationId:id,legalName:"Example PLC",displayName:"Example",registrationNumber:null,countryCode:"ET",baseCurrency:"ETB",createdAt:"2026-12-01T00:00:00.000Z"})),
    updateOrganization:vi.fn(async(id,input)=>({organizationId:id,legalName:input.legalName??"Example PLC",displayName:input.displayName??"Example",registrationNumber:input.registrationNumber??null,countryCode:"ET",baseCurrency:"ETB",createdAt:"2026-12-01T00:00:00.000Z"})),
    listMembers:vi.fn(async()=>[]),
    inviteMember:vi.fn(async input=>({userId:"invite-1",email:input.email,displayName:"Invited",role:input.role,status:"invited" as const}))
  };
  return {service:new OrganizationApplicationService(repository),repository};
}
describe("MYFIN organization access policy",()=>{
  it("requires active membership before reading organization data",async()=>{
    const f=fixture();
    await f.service.getOrganization(owner,"org-1");
    expect(f.repository.getOrganization).toHaveBeenCalledWith("org-1");
  });
  it("allows owner edits and denies viewer edits",async()=>{
    const f=fixture();
    const updated=await f.service.updateOrganization(owner,"org-1",{displayName:"Updated Example"});
    expect(updated.displayName).toBe("Updated Example");
    await expect(f.service.updateOrganization(viewer,"org-1",{displayName:"Not Allowed"})).rejects.toThrow(/administrator role/i);
  });
  it("allows owner invitations and normalizes email addresses",async()=>{
    const f=fixture();
    const invited=await f.service.inviteMember(owner,"org-1"," NEW@EXAMPLE.COM ","member");
    expect(invited.email).toBe("new@example.com");
  });
  it("denies viewer invitations and owner-role assignment",async()=>{
    const f=fixture();
    await expect(f.service.inviteMember(viewer,"org-1","new@example.com","member")).rejects.toThrow(/administrator role/i);
    await expect(f.service.inviteMember(owner,"org-1","new@example.com","owner")).rejects.toThrow(/owner role/i);
  });
});
