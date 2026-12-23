import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { hash as argonHash, verify as argonVerify, Algorithm } from "@node-rs/argon2";
import nodemailer from "nodemailer";
import type { AuthenticatedPrincipal } from "./http-api.js";
import type { IdentityChallenge, IdentityChallengeRepository, IdentityRepository, IdentitySessionService, IdentityUser, OrganizationProvisioner, PasswordHasher } from "./identity-service.js";
import type { OrganizationAccessRepository } from "./organization-service.js";
import type { OrganizationMember, OrganizationProfile, OrganizationRole, SubscriptionMode, SubscriptionPlan, SubscriptionSummary } from "./backend-contracts.js";
import type { BillingGateway, SubscriptionRepository } from "./subscription-service.js";
import { getSubscriptionPlan } from "../subscriptions/catalog.js";

const sha256 = (value:string) => createHash("sha256").update(value).digest("hex");
const now = () => new Date();
function mapUser(row:Record<string,unknown>):IdentityUser {
  return { userId:String(row.user_id),email:String(row.email),passwordHash:String(row.password_hash),displayName:String(row.display_name),
    phoneE164:row.phone_e164===null?null:String(row.phone_e164),locale:row.locale as "am-ET"|"en-ET",
    accountKind:row.account_kind as "personal"|"organization",emailVerifiedAt:row.email_verified_at?new Date(String(row.email_verified_at)).toISOString():null,
    createdAt:new Date(String(row.created_at)).toISOString() };
}
export class PostgresIdentityRepository implements IdentityRepository {
  constructor(private readonly pool:Pool) {}
  async findByEmail(email:string):Promise<IdentityUser|null>{const r=await this.pool.query("SELECT * FROM myfin_users WHERE lower(email)=lower($1)",[email]);return r.rows[0]?mapUser(r.rows[0]):null;}
  async findById(userId:string):Promise<IdentityUser|null>{const r=await this.pool.query("SELECT * FROM myfin_users WHERE user_id=$1",[userId]);return r.rows[0]?mapUser(r.rows[0]):null;}
  async createUnverified(input:Omit<IdentityUser,"emailVerifiedAt">&{readonly idempotencyKey:string}):Promise<IdentityUser>{
    const inserted=await this.pool.query("INSERT INTO myfin_users(user_id,email,password_hash,display_name,phone_e164,locale,account_kind,created_at,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(idempotency_key) DO NOTHING RETURNING *",
      [input.userId,input.email,input.passwordHash,input.displayName,input.phoneE164,input.locale,input.accountKind,input.createdAt,input.idempotencyKey]);
    if(inserted.rows[0])return mapUser(inserted.rows[0]);
    const existing=await this.pool.query("SELECT * FROM myfin_users WHERE idempotency_key=$1",[input.idempotencyKey]);
    if(!existing.rows[0]||String(existing.rows[0].email).toLowerCase()!==input.email.toLowerCase())throw new Error("Registration idempotency key conflict.");
    return mapUser(existing.rows[0]);
  }
  async markEmailVerified(userId:string,verifiedAt:string):Promise<IdentityUser>{
    const r=await this.pool.query("UPDATE myfin_users SET email_verified_at=COALESCE(email_verified_at,$2) WHERE user_id=$1 RETURNING *",[userId,verifiedAt]);
    if(!r.rows[0])throw new Error("not found");return mapUser(r.rows[0]);
  }
  async updatePasswordHash(userId:string,passwordHash:string):Promise<void>{
    const r=await this.pool.query("UPDATE myfin_users SET password_hash=$2 WHERE user_id=$1",[userId,passwordHash]);
    if(r.rowCount!==1)throw new Error("not found");
  }
  async updateProfile(userId:string,input:Partial<Pick<IdentityUser,"displayName"|"phoneE164"|"locale">>):Promise<IdentityUser>{
    const columns:Record<string,string>={displayName:"display_name",phoneE164:"phone_e164",locale:"locale"};
    const entries=Object.entries(input).filter(([key])=>key in columns);
    if(!entries.length){const user=await this.findById(userId);if(!user)throw new Error("not found");return user;}
    const values:unknown[]=[userId],sets:string[]=[];
    for(const [key,value] of entries){values.push(key==="displayName"&&typeof value==="string"?value.trim():value);sets.push(columns[key]+"=$"+values.length);}
    const r=await this.pool.query("UPDATE myfin_users SET "+sets.join(",")+" WHERE user_id=$1 RETURNING *",values);
    if(!r.rows[0])throw new Error("not found");return mapUser(r.rows[0]);
  }
}
export class PostgresChallengeRepository implements IdentityChallengeRepository {
  constructor(private readonly pool:Pool) {}
  async create(input:Omit<IdentityChallenge,"attempts"|"consumedAt">):Promise<void>{
    await this.pool.query("INSERT INTO myfin_challenges(challenge_id,user_id,purpose,code_hash,expires_at) VALUES($1,$2,$3,$4,$5)",[input.challengeId,input.userId,input.purpose,input.codeHash,input.expiresAt]);
  }
  async find(challengeId:string):Promise<IdentityChallenge|null>{
    const r=await this.pool.query("SELECT challenge_id,user_id,purpose,code_hash,expires_at,attempts,consumed_at FROM myfin_challenges WHERE challenge_id=$1",[challengeId]);
    const x=r.rows[0];return x?{challengeId:String(x.challenge_id),userId:String(x.user_id),purpose:x.purpose as IdentityChallenge["purpose"],codeHash:String(x.code_hash),expiresAt:new Date(String(x.expires_at)).toISOString(),attempts:Number(x.attempts),consumedAt:x.consumed_at?new Date(String(x.consumed_at)).toISOString():null}:null;
  }
  async recordFailedAttempt(challengeId:string):Promise<void>{await this.pool.query("UPDATE myfin_challenges SET attempts=attempts+1 WHERE challenge_id=$1 AND consumed_at IS NULL",[challengeId]);}
  async consume(challengeId:string,consumedAt:string):Promise<boolean>{
    const r=await this.pool.query("UPDATE myfin_challenges SET consumed_at=$2 WHERE challenge_id=$1 AND consumed_at IS NULL AND expires_at>now() AND attempts<5",[challengeId,consumedAt]);return r.rowCount===1;
  }
}
function signAccess(payload:Record<string,unknown>,secret:Buffer):string{
  const header=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const body=Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signing=header+"."+body;return signing+"."+createHmac("sha256",secret).update(signing).digest("base64url");
}
export class PostgresSessionService implements IdentitySessionService {
  constructor(private readonly pool:Pool,private readonly secret:Buffer,private readonly accessTtlSeconds=900,private readonly refreshTtlDays=30) {
    if(secret.length<32)throw new Error("AUTH_TOKEN_SECRET must contain at least 32 bytes.");
  }
  private access(userId:string,sessionId:string):{token:string;expiresAt:string}{
    const exp=Math.floor(Date.now()/1000)+this.accessTtlSeconds;
    return {token:signAccess({sub:userId,sid:sessionId,iat:Math.floor(Date.now()/1000),exp},this.secret),expiresAt:new Date(exp*1000).toISOString()};
  }
  async issue(user:IdentityUser,deviceId:string){
    const sessionId=randomUUID(),refreshToken=randomBytes(32).toString("base64url"),expiresAt=new Date(Date.now()+this.refreshTtlDays*86400000);
    await this.pool.query("INSERT INTO myfin_sessions(session_id,user_id,device_id,refresh_token_hash,refresh_expires_at) VALUES($1,$2,$3,$4,$5)",[sessionId,user.userId,deviceId.slice(0,160),sha256(refreshToken),expiresAt]);
    const access=this.access(user.userId,sessionId);
    return {accessToken:access.token,accessTokenExpiresAt:access.expiresAt,refreshToken,sessionId};
  }
  async refresh(refreshToken:string){
    const oldHash=sha256(refreshToken),r=await this.pool.query("SELECT session_id,user_id,device_id FROM myfin_sessions WHERE refresh_token_hash=$1 AND revoked_at IS NULL AND refresh_expires_at>now()",[oldHash]);
    const row=r.rows[0];if(!row)throw new Error("invalid token");
    const nextRefresh=randomBytes(32).toString("base64url"),expiresAt=new Date(Date.now()+this.refreshTtlDays*86400000);
    const changed=await this.pool.query("UPDATE myfin_sessions SET refresh_token_hash=$2,refresh_expires_at=$3,last_seen_at=now() WHERE session_id=$1 AND refresh_token_hash=$4 AND revoked_at IS NULL",[row.session_id,sha256(nextRefresh),expiresAt,oldHash]);
    if(changed.rowCount!==1)throw new Error("revoked refresh token");
    const access=this.access(String(row.user_id),String(row.session_id));
    return {accessToken:access.token,accessTokenExpiresAt:access.expiresAt,refreshToken:nextRefresh,sessionId:String(row.session_id)};
  }
  async revoke(userId:string,sessionId:string):Promise<void>{await this.pool.query("UPDATE myfin_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1 AND session_id=$2",[userId,sessionId]);}
  async revokeAll(userId:string):Promise<void>{await this.pool.query("UPDATE myfin_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",[userId]);}
  async authenticate(accessToken:string):Promise<AuthenticatedPrincipal>{
    const parts=accessToken.split(".");if(parts.length!==3)throw new Error("invalid token");
    const signing=parts[0]+"."+parts[1],expected=createHmac("sha256",this.secret).update(signing).digest();
    let actual:Buffer,payload:Record<string,unknown>;
    try{actual=Buffer.from(parts[2]!,"base64url");payload=JSON.parse(Buffer.from(parts[1]!,"base64url").toString("utf8")) as Record<string,unknown>;}catch{throw new Error("invalid token");}
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected)||typeof payload.sub!=="string"||typeof payload.sid!=="string"||typeof payload.exp!=="number"||payload.exp<=Math.floor(Date.now()/1000))throw new Error("invalid token");
    const active=await this.pool.query("SELECT 1 FROM myfin_sessions WHERE session_id=$1 AND user_id=$2 AND revoked_at IS NULL AND refresh_expires_at>now()",[payload.sid,payload.sub]);
    if(!active.rowCount)throw new Error("revoked token");
    const memberships=await this.pool.query("SELECT organization_id FROM myfin_memberships WHERE user_id=$1 AND status='active'",[payload.sub]);
    return {userId:payload.sub,sessionId:payload.sid,organizationIds:memberships.rows.map(x=>String(x.organization_id))};
  }
}
export class Argon2idPasswordHasher implements PasswordHasher {
  async hash(password:string):Promise<string>{return argonHash(password,{algorithm:Algorithm.Argon2id,memoryCost:19456,timeCost:2,parallelism:1,outputLen:32});}
  async verify(passwordHash:string,password:string):Promise<boolean>{try{return await argonVerify(passwordHash,password);}catch{return false;}}
}
export class SmtpIdentityDelivery {
  private readonly transport:ReturnType<typeof nodemailer.createTransport>;
  private readonly from:string;
  constructor(options:{host:string;port:number;secure:boolean;user:string;password:string;from:string;requireTLS?:boolean}){
    this.from=options.from;
    this.transport=nodemailer.createTransport({
      host:options.host,port:options.port,secure:options.secure,
      auth:{user:options.user,pass:options.password},
      requireTLS:options.requireTLS??false,
      tls:{minVersion:"TLSv1.2",rejectUnauthorized:true},
      connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000
    });
  }
  async verify():Promise<void>{await this.transport.verify();}
  close():void{this.transport.close();}
  async sendVerification(email:string,code:string,expiresAt:string):Promise<void>{
    await this.transport.sendMail({from:this.from,to:email,subject:"Verify your MYFIN account",text:"Your MYFIN verification code is "+code+". It expires at "+expiresAt+". If you did not request this, ignore this message."});
  }
  async sendRecovery(email:string,code:string,expiresAt:string):Promise<void>{
    await this.transport.sendMail({from:this.from,to:email,subject:"MYFIN account recovery",text:"Your MYFIN account recovery code is "+code+". It expires at "+expiresAt+". If you did not request this, secure your account."});
  }
}

export class BrevoIdentityDelivery {
  private readonly apiKey:string;
  private readonly from:string;
  private readonly senderName:string;
  private readonly endpoint="https://api.brevo.com/v3";
  constructor(options:{apiKey:string;from:string;senderName?:string}){
    this.apiKey=options.apiKey.trim();
    this.from=options.from.trim();
    this.senderName=options.senderName?.trim()||"MYFIN";
    if(!this.apiKey)throw new Error("BREVO_API_KEY is required.");
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.from))throw new Error("BREVO_FROM_EMAIL must be a valid verified sender address.");
  }
  private async request(path:string,body?:Record<string,unknown>):Promise<void>{
    const response=await fetch(this.endpoint+path,{
      method:body?"POST":"GET",
      headers:{"api-key":this.apiKey,"accept":"application/json",...(body?{"content-type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),
      signal:AbortSignal.timeout(10000)
    });
    if(!response.ok)throw new Error("Brevo email provider request failed with HTTP "+response.status+".");
  }
  async verify():Promise<void>{await this.request("/account");}
  close():void{}
  private async send(email:string,subject:string,textContent:string):Promise<void>{
    await this.request("/smtp/email",{sender:{name:this.senderName,email:this.from},to:[{email}],subject,textContent});
  }
  async sendVerification(email:string,code:string,expiresAt:string):Promise<void>{
    await this.send(email,"Verify your MYFIN account","Your MYFIN verification code is "+code+". It expires at "+expiresAt+". If you did not request this, ignore this message.");
  }
  async sendRecovery(email:string,code:string,expiresAt:string):Promise<void>{
    await this.send(email,"MYFIN account recovery","Your MYFIN account recovery code is "+code+". It expires at "+expiresAt+". If you did not request this, secure your account.");
  }
}
export class PostgresRateLimiter {
  constructor(private readonly pool:Pool,private readonly limits:Readonly<Record<string,number>>={register:5,login:10,verify:10,recovery:5}){}
  async assertAllowed(key:string,operation:"register"|"login"|"verify"|"recovery"):Promise<void>{
    const r=await this.pool.query("INSERT INTO myfin_rate_limits(rate_key,operation,window_started_at,request_count) VALUES($1,$2,now(),1) ON CONFLICT(rate_key,operation) DO UPDATE SET request_count=CASE WHEN myfin_rate_limits.window_started_at<now()-interval '1 minute' THEN 1 ELSE myfin_rate_limits.request_count+1 END,window_started_at=CASE WHEN myfin_rate_limits.window_started_at<now()-interval '1 minute' THEN now() ELSE myfin_rate_limits.window_started_at END RETURNING request_count",[sha256(key),operation]);
    if(Number(r.rows[0]?.request_count??0)>(this.limits[operation]??5))throw new Error("rate limit exceeded");
  }
}
export class PostgresOrganizationRepository implements OrganizationAccessRepository,OrganizationProvisioner {
  constructor(private readonly pool:Pool){}
  async createForOwner(user:IdentityUser,input:NonNullable<import("./backend-contracts.js").RegisterRequest["organization"]>):Promise<void>{
    const client=await this.pool.connect();
    try{await client.query("BEGIN");const orgId=randomUUID();await client.query("INSERT INTO myfin_organizations(organization_id,legal_name,display_name,registration_number,country_code,base_currency) VALUES($1,$2,$3,$4,'ET','ETB')",[orgId,input.legalName.trim(),input.displayName.trim(),input.registrationNumber??null]);await client.query("INSERT INTO myfin_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')",[orgId,user.userId]);await client.query("COMMIT");}
    catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }
  async findMembership(userId:string,organizationId:string){const r=await this.pool.query("SELECT role,status FROM myfin_memberships WHERE user_id=$1 AND organization_id=$2",[userId,organizationId]);return r.rows[0]?{role:r.rows[0].role as OrganizationRole,status:r.rows[0].status as "invited"|"active"|"suspended"}:null;}
  async listOrganizationsForUser(userId:string):Promise<readonly OrganizationProfile[]>{
    const r=await this.pool.query("SELECT o.* FROM myfin_organizations o JOIN myfin_memberships m ON m.organization_id=o.organization_id WHERE m.user_id=$1 AND m.status='active' ORDER BY o.created_at",[userId]);
    return r.rows.map(x=>({organizationId:String(x.organization_id),legalName:String(x.legal_name),displayName:String(x.display_name),registrationNumber:x.registration_number?String(x.registration_number):null,countryCode:String(x.country_code),baseCurrency:String(x.base_currency),createdAt:new Date(String(x.created_at)).toISOString()}));
  }
  async updateOrganization(organizationId:string,input:Partial<Pick<OrganizationProfile,"legalName"|"displayName"|"registrationNumber">>):Promise<OrganizationProfile|null>{
    const columns:Record<string,string>={legalName:"legal_name",displayName:"display_name",registrationNumber:"registration_number"};
    const entries=Object.entries(input).filter(([key])=>key in columns);
    if(!entries.length)return this.getOrganization(organizationId);
    const values:unknown[]=[organizationId],sets:string[]=[];
    for(const [key,value] of entries){values.push(typeof value==="string"?value.trim():value);sets.push(columns[key]+"=$"+values.length);}
    const r=await this.pool.query("UPDATE myfin_organizations SET "+sets.join(",")+" WHERE organization_id=$1 RETURNING *",values);
    const x=r.rows[0];return x?{organizationId:String(x.organization_id),legalName:String(x.legal_name),displayName:String(x.display_name),registrationNumber:x.registration_number?String(x.registration_number):null,countryCode:String(x.country_code),baseCurrency:String(x.base_currency),createdAt:new Date(String(x.created_at)).toISOString()}:null;
  }
  async getOrganization(organizationId:string):Promise<OrganizationProfile|null>{const r=await this.pool.query("SELECT * FROM myfin_organizations WHERE organization_id=$1",[organizationId]);const x=r.rows[0];return x?{organizationId:String(x.organization_id),legalName:String(x.legal_name),displayName:String(x.display_name),registrationNumber:x.registration_number?String(x.registration_number):null,countryCode:String(x.country_code),baseCurrency:String(x.base_currency),createdAt:new Date(String(x.created_at)).toISOString()}:null;}
  async listMembers(organizationId:string):Promise<readonly OrganizationMember[]>{
    const active=await this.pool.query("SELECT u.user_id,u.email,u.display_name,m.role,m.status FROM myfin_memberships m JOIN myfin_users u ON u.user_id=m.user_id WHERE m.organization_id=$1",[organizationId]);
    const invited=await this.pool.query("SELECT invitation_id,email,role,status FROM myfin_org_invitations WHERE organization_id=$1 AND status='pending' AND expires_at>now()",[organizationId]);
    return [...active.rows.map(x=>({userId:String(x.user_id),email:String(x.email),displayName:String(x.display_name),role:x.role as OrganizationRole,status:x.status as OrganizationMember["status"]})),...invited.rows.map(x=>({userId:null as string|null,invitationId:String(x.invitation_id),email:String(x.email),displayName:String(x.email),role:x.role as OrganizationRole,status:"invited" as const}))];
  }
  async inviteMember(input:{readonly organizationId:string;readonly email:string;readonly role:Exclude<OrganizationRole,"owner">;readonly invitedBy:string}):Promise<OrganizationMember>{
    const existing=await this.pool.query("SELECT user_id,email,display_name FROM myfin_users WHERE lower(email)=lower($1)",[input.email]);
    if(existing.rows[0]){
      const membership=await this.pool.query("INSERT INTO myfin_memberships(organization_id,user_id,role,status,invited_by) VALUES($1,$2,$3,'invited',$4) ON CONFLICT(organization_id,user_id) DO UPDATE SET role=CASE WHEN myfin_memberships.status='active' THEN myfin_memberships.role ELSE EXCLUDED.role END,status=CASE WHEN myfin_memberships.status='active' THEN 'active' ELSE 'invited' END,invited_by=EXCLUDED.invited_by RETURNING role,status",[input.organizationId,existing.rows[0].user_id,input.role,input.invitedBy]);
      return {userId:String(existing.rows[0].user_id),email:String(existing.rows[0].email),displayName:String(existing.rows[0].display_name),role:membership.rows[0]!.role as OrganizationRole,status:membership.rows[0]!.status as OrganizationMember["status"]};
    }
    const invitationId=randomUUID();await this.pool.query("INSERT INTO myfin_org_invitations(invitation_id,organization_id,email,role,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '7 days') ON CONFLICT(organization_id,email,status) DO UPDATE SET role=EXCLUDED.role,invited_by=EXCLUDED.invited_by,expires_at=EXCLUDED.expires_at",[invitationId,input.organizationId,input.email,input.role,input.invitedBy]);
    return {userId:null,invitationId,email:input.email,displayName:input.email,role:input.role,status:"invited"};
  }
}
export class PostgresSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly pool:Pool){}
  async getCurrent(userId:string):Promise<SubscriptionSummary>{
    const r=await this.pool.query("SELECT s.*,u.created_at AS user_created_at FROM myfin_users u LEFT JOIN LATERAL (SELECT * FROM myfin_subscriptions WHERE user_id=u.user_id ORDER BY created_at DESC LIMIT 1) s ON true WHERE u.user_id=$1",[userId]);
    const row=r.rows[0];if(!row)throw new Error("not found");
    const storedMode=(row.mode??"free") as SubscriptionMode;
    const storedStatus=(row.status??"active") as SubscriptionSummary["status"];
    const renewal=row.renews_at?new Date(String(row.renews_at)):null;
    const ended=storedStatus==="expired"||(storedStatus==="cancelled"&&(!renewal||renewal.getTime()<=Date.now()));
    const mode=ended?"free":storedMode;
    const status=ended?"active":storedStatus;
    const e=await this.pool.query("SELECT entitlement_key,enabled,usage_limit,used FROM myfin_entitlements WHERE user_id=$1",[userId]);
    const entitlements=!ended&&e.rows.length?e.rows.map(x=>({key:String(x.entitlement_key),enabled:Boolean(x.enabled),limit:x.usage_limit===null?null:Number(x.usage_limit),used:Number(x.used)})):
      Object.entries(getSubscriptionPlan(mode).limits).map(([key,limit])=>({key,enabled:true,limit,used:0}));
    return {mode,status,startedAt:new Date(String(ended?row.user_created_at:(row.started_at??row.user_created_at))).toISOString(),renewsAt:ended?null:(renewal?.toISOString()??null),cancelAtPeriodEnd:ended?false:Boolean(row.cancel_at_period_end),entitlements};
  }
  async getPrices(): Promise<Readonly<Partial<Record<SubscriptionMode, SubscriptionPlan["price"]>>>> {
    const r=await this.pool.query("SELECT mode,amount_minor,currency,interval FROM myfin_plan_prices WHERE active=true");
    return Object.fromEntries(r.rows.map(x=>[String(x.mode),{amountMinor:String(x.amount_minor),currency:String(x.currency),interval:x.interval as "month"|"year"}]));
  }
}
export class DisabledBillingGateway implements BillingGateway {
  async createCheckout():Promise<never>{throw new Error("Billing provider is not configured. MYFIN will not claim a payment or upgrade until a verified provider is enabled.");}
  async cancel():Promise<never>{throw new Error("Billing provider is not configured. Contact MYFIN support to manage an existing paid subscription.");}
}
