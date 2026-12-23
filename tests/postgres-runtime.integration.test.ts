import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { Argon2idPasswordHasher, DisabledBillingGateway, PostgresChallengeRepository, PostgresIdentityRepository, PostgresOrganizationRepository, PostgresRateLimiter, PostgresSessionService, PostgresSubscriptionRepository } from "../src/platform/postgres-runtime.js";
import { IdentityApplicationService } from "../src/platform/identity-service.js";
import { OrganizationApplicationService } from "../src/platform/organization-service.js";
import { SubscriptionApplicationService } from "../src/platform/subscription-service.js";

const enabled=Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("PostgreSQL backend integration",()=>{
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  const sent:{kind:string;email:string;code:string}[]=[];
  const pepper="integration-only-challenge-pepper-32-bytes";
  const tokenSecret=Buffer.from("integration-only-access-token-secret-32-bytes");
  let identity:IdentityApplicationService;
  let sessions:PostgresSessionService;
  let organizations:OrganizationApplicationService;
  let subscriptions:SubscriptionApplicationService;
  beforeAll(async()=>{
    for(const file of ["001_identity_organizations_subscriptions.sql","002_organization_invitations.sql"]){
      await pool.query(await readFile(new URL("../backend/migrations/"+file,import.meta.url),"utf8"));
    }
    await pool.query("TRUNCATE myfin_org_invitations,myfin_entitlements,myfin_subscriptions,myfin_sessions,myfin_challenges,myfin_memberships,myfin_organizations,myfin_users,myfin_rate_limits RESTART IDENTITY CASCADE");
    const users=new PostgresIdentityRepository(pool),orgRepo=new PostgresOrganizationRepository(pool);
    sessions=new PostgresSessionService(pool,tokenSecret,900,30);
    identity=new IdentityApplicationService(users,new PostgresChallengeRepository(pool),new Argon2idPasswordHasher(),sessions,
      {sendVerification:async(email,code)=>{sent.push({kind:"verify",email,code});},sendRecovery:async(email,code)=>{sent.push({kind:"recovery",email,code});}},
      new PostgresRateLimiter(pool),orgRepo,600000,pepper);
    organizations=new OrganizationApplicationService(orgRepo);
    subscriptions=new SubscriptionApplicationService(new PostgresSubscriptionRepository(pool),new DisabledBillingGateway());
  },30000);
  afterAll(async()=>{await pool.end();});
  it("registers, verifies, creates an organization, rotates refresh credentials and enforces revocation",async()=>{
    const registration=await identity.register({email:"owner@myfin.integration",password:"StrongPassword123",displayName:"MYFIN Owner",accountKind:"organization",locale:"en-ET",organization:{legalName:"MYFIN Integration PLC",displayName:"MYFIN Integration"},idempotencyKey:"integration-register-001"});
    expect(registration.challengeId).toBeTruthy();
    expect(sent[0]?.kind).toBe("verify");
    const verified=await identity.verifyEmail({challengeId:registration.challengeId,oneTimeCode:sent[0]!.code},"integration-device");
    const principal=await sessions.authenticate(verified.session.accessToken);
    expect(principal.organizationIds).toHaveLength(1);
    const owned=await organizations.listOrganizations(principal);
    expect(owned[0]?.displayName).toBe("MYFIN Integration");
    const updatedOrganization=await organizations.updateOrganization(principal,owned[0]!.organizationId,{displayName:"MYFIN Integration Updated"});
    expect(updatedOrganization.displayName).toBe("MYFIN Integration Updated");
    const invitation=await organizations.inviteMember(principal,owned[0]!.organizationId,"new.member@myfin.integration","finance_manager");
    expect(invitation.userId).toBeNull();
    expect((await organizations.listMembers(principal,owned[0]!.organizationId)).some(member=>member.invitationId===invitation.invitationId)).toBe(true);
    const ownerAgain=await organizations.inviteMember(principal,owned[0]!.organizationId,"owner@myfin.integration","member");
    expect(ownerAgain.status).toBe("active");
    expect(ownerAgain.role).toBe("owner");
    const rotated=await sessions.refresh(verified.session.refreshToken);
    await expect(sessions.refresh(verified.session.refreshToken)).rejects.toThrow(/invalid token/i);
    expect((await sessions.authenticate(rotated.accessToken)).userId).toBe(principal.userId);
    await sessions.revoke(principal.userId,principal.sessionId);
    await expect(sessions.authenticate(rotated.accessToken)).rejects.toThrow(/revoked/i);
  },30000);
  it("recovers a verified account, rotates credentials and exposes Free subscription entitlements",async()=>{
    const user=await new PostgresIdentityRepository(pool).findByEmail("owner@myfin.integration");
    expect(user?.emailVerifiedAt).not.toBeNull();
    const recovery=await identity.startRecovery({email:"owner@myfin.integration",delivery:"email"});
    const recoveryMessage=[...sent].reverse().find(item=>item.kind==="recovery");
    expect(recoveryMessage).toBeTruthy();
    await identity.completeRecovery({challengeId:recovery.challengeId,oneTimeCode:recoveryMessage!.code,newPassword:"RecoveredPassword456"});
    await expect(identity.login({email:"owner@myfin.integration",password:"StrongPassword123",deviceId:"old-device"})).rejects.toThrow(/invalid credentials/i);
    const loggedIn=await identity.login({email:"owner@myfin.integration",password:"RecoveredPassword456",deviceId:"new-device"});
    const principal=await sessions.authenticate(loggedIn.session.accessToken);
    const current=await subscriptions.getSubscription(principal);
    expect(current.mode).toBe("free");
    expect(current.entitlements.length).toBeGreaterThan(0);
    expect(await subscriptions.listPlans()).toHaveLength(5);
  },30000);
});
