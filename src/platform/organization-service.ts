import type { OrganizationMember, OrganizationProfile, OrganizationRole } from "./backend-contracts.js";
import type { AuthenticatedPrincipal } from "./http-api.js";
export interface OrganizationAccessRepository {
  findMembership(userId: string, organizationId: string): Promise<{ readonly role: OrganizationRole; readonly status: "invited" | "active" | "suspended" } | null>;
  getOrganization(organizationId: string): Promise<OrganizationProfile | null>;
  listOrganizationsForUser(userId: string): Promise<readonly OrganizationProfile[]>;
  updateOrganization(organizationId: string, input: Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>): Promise<OrganizationProfile | null>;
  listMembers(organizationId: string): Promise<readonly OrganizationMember[]>;
  inviteMember(input: { readonly organizationId: string; readonly email: string; readonly role: Exclude<OrganizationRole,"owner">; readonly invitedBy: string }): Promise<OrganizationMember>;
}
function normalizeEmail(value: string): string {
  const email=value.trim().toLowerCase();
  if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error("A valid member email is required.");
  return email;
}
export class OrganizationApplicationService {
  constructor(private readonly repository: OrganizationAccessRepository) {}
  private async membership(principal:AuthenticatedPrincipal,organizationId:string) {
    const member=await this.repository.findMembership(principal.userId,organizationId);
    if(!member||member.status!=="active")throw new Error("forbidden: active organization membership required");
    return member;
  }
  async listOrganizations(principal:AuthenticatedPrincipal):Promise<readonly OrganizationProfile[]>{
    return this.repository.listOrganizationsForUser(principal.userId);
  }
  async getOrganization(principal:AuthenticatedPrincipal,organizationId:string):Promise<OrganizationProfile>{
    await this.membership(principal,organizationId);
    const organization=await this.repository.getOrganization(organizationId);
    if(!organization)throw new Error("not found");
    return organization;
  }
  async updateOrganization(principal:AuthenticatedPrincipal,organizationId:string,input:Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>):Promise<OrganizationProfile>{
    const member=await this.membership(principal,organizationId);
    if(member.role!=="owner"&&member.role!=="admin")throw new Error("forbidden: organization administrator role required");
    if(input.legalName!==undefined&&(input.legalName.trim().length<2||input.legalName.trim().length>180))throw new Error("validation: organization legal name is invalid");
    if(input.displayName!==undefined&&(input.displayName.trim().length<2||input.displayName.trim().length>120))throw new Error("validation: organization display name is invalid");
    if(input.registrationNumber!==undefined&&input.registrationNumber!==null&&input.registrationNumber.trim().length>100)throw new Error("validation: registration number is invalid");
    const patch:Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>={
      ...(input.legalName!==undefined?{legalName:input.legalName.trim()}:{}),
      ...(input.displayName!==undefined?{displayName:input.displayName.trim()}:{}),
      ...(input.registrationNumber!==undefined?{registrationNumber:input.registrationNumber===null?null:input.registrationNumber.trim()}: {})
    };
    const updated=await this.repository.updateOrganization(organizationId,patch);
    if(!updated)throw new Error("not found");
    return updated;
  }
  async listMembers(principal:AuthenticatedPrincipal,organizationId:string):Promise<readonly OrganizationMember[]>{
    await this.membership(principal,organizationId);
    return this.repository.listMembers(organizationId);
  }
  async inviteMember(principal:AuthenticatedPrincipal,organizationId:string,email:string,role:OrganizationRole):Promise<OrganizationMember>{
    const member=await this.membership(principal,organizationId);
    if(member.role!=="owner"&&member.role!=="admin")throw new Error("forbidden: organization administrator role required");
    if(role==="owner")throw new Error("validation: owner role cannot be granted through an invitation");
    const allowed:readonly OrganizationRole[]=["admin","finance_manager","member","viewer"];
    if(!allowed.includes(role))throw new Error("validation: unsupported organization role");
    return this.repository.inviteMember({organizationId,email:normalizeEmail(email),role,invitedBy:principal.userId});
  }
}
