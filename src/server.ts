import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { Argon2idPasswordHasher, DisabledBillingGateway, PostgresChallengeRepository, PostgresIdentityRepository, PostgresOrganizationRepository, PostgresRateLimiter, PostgresSessionService, PostgresSubscriptionRepository, SmtpIdentityDelivery, BrevoIdentityDelivery } from "./platform/postgres-runtime.js";
import { IdentityApplicationService } from "./platform/identity-service.js";
import { OrganizationApplicationService } from "./platform/organization-service.js";
import { SubscriptionApplicationService } from "./platform/subscription-service.js";
import { composeMyfinBackendServices } from "./platform/backend-composition.js";
import { createMyfinApiHandler } from "./platform/http-api.js";

const production = process.env.NODE_ENV === "production";
function required(name:string):string {
  const value=process.env[name]?.trim();
  if(!value)throw new Error("Missing required environment variable: "+name);
  return value;
}
function validateProductionConfiguration(connectionString:string,origins:string[]):void {
  if(!production)return;
  let database:URL;
  try{database=new URL(connectionString);}catch{throw new Error("DATABASE_URL must be a valid PostgreSQL URL.");}
  if(!["postgres:","postgresql:"].includes(database.protocol)||!database.hostname||["localhost","127.0.0.1","::1"].includes(database.hostname))throw new Error("Production DATABASE_URL must point to a remote PostgreSQL service.");
  if(!["require","verify-ca","verify-full"].includes(database.searchParams.get("sslmode")??""))throw new Error("Production DATABASE_URL must set sslmode=require or stricter.");
  if(origins.length===0)throw new Error("CORS_ALLOWED_ORIGINS must contain at least one HTTPS web origin in production.");
  for(const value of origins){
    let origin:URL;
    try{origin=new URL(value);}catch{throw new Error("CORS_ALLOWED_ORIGINS contains an invalid origin.");}
    if(origin.protocol!=="https:"||origin.origin!==value||origin.pathname!=="/"||origin.search||origin.hash)throw new Error("Every production CORS origin must be an exact HTTPS origin without a path.");
  }
  const provider=process.env.EMAIL_PROVIDER??"smtp";
  if(provider==="brevo"){
    required("BREVO_API_KEY");
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(required("BREVO_FROM_EMAIL")))throw new Error("BREVO_FROM_EMAIL must be a valid verified sender address.");
  } else if(provider==="smtp"){
    const smtpPort=Number(required("SMTP_PORT"));
    const smtpSecure=process.env.SMTP_SECURE==="true";
    if(!Number.isInteger(smtpPort)||![465,587].includes(smtpPort))throw new Error("Production SMTP_PORT must be 465 or 587.");
    if(smtpSecure!==(smtpPort===465))throw new Error("Use implicit TLS on port 465 or STARTTLS on port 587 (SMTP_SECURE=false).");
    if(process.env.SMTP_REQUIRE_TLS==="false")throw new Error("SMTP_REQUIRE_TLS cannot be disabled in production.");
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(required("SMTP_FROM")))throw new Error("SMTP_FROM must be a valid sender email address on the verified provider domain.");
  } else throw new Error("EMAIL_PROVIDER must be brevo or smtp.");
}
async function migrate(pool:Pool) {
  await pool.query("CREATE TABLE IF NOT EXISTS myfin_schema_migrations(version TEXT PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  for(const file of ["001_identity_organizations_subscriptions.sql","002_organization_invitations.sql"]) {
    const found=await pool.query("SELECT 1 FROM myfin_schema_migrations WHERE version=$1",[file]);
    if(found.rowCount)continue;
    const sql=await readFile(new URL("../backend/migrations/"+file,import.meta.url),"utf8");
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO myfin_schema_migrations(version) VALUES($1)",[file]);
      await client.query("COMMIT");
    } catch(error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
}
async function main() {
  const connectionString=required("DATABASE_URL");
  const secret=Buffer.from(required("AUTH_TOKEN_SECRET"),"utf8");
  if(secret.length<32)throw new Error("AUTH_TOKEN_SECRET must contain at least 32 UTF-8 bytes.");
  const challengePepper=required("CHALLENGE_CODE_PEPPER");
  if(Buffer.byteLength(challengePepper,"utf8")<32)throw new Error("CHALLENGE_CODE_PEPPER must contain at least 32 UTF-8 bytes.");
  const originValues=(process.env.CORS_ALLOWED_ORIGINS??"").split(",").map(x=>x.trim()).filter(Boolean);
  validateProductionConfiguration(connectionString,originValues);
  const pool=new Pool({connectionString,ssl:production?{rejectUnauthorized:true}:undefined,max:10,idleTimeoutMillis:30000,connectionTimeoutMillis:10000});
  await migrate(pool);
  const identityRepository=new PostgresIdentityRepository(pool);
  const organizationRepository=new PostgresOrganizationRepository(pool);
  const emailProvider=process.env.EMAIL_PROVIDER??"smtp";
  const delivery=emailProvider==="brevo"
    ?new BrevoIdentityDelivery({apiKey:required("BREVO_API_KEY"),from:required("BREVO_FROM_EMAIL"),...(process.env.BREVO_SENDER_NAME?{senderName:process.env.BREVO_SENDER_NAME}:{})})
    :new SmtpIdentityDelivery({
      host:required("SMTP_HOST"),port:Number(required("SMTP_PORT")),secure:process.env.SMTP_SECURE==="true",
      user:required("SMTP_USER"),password:required("SMTP_PASSWORD"),from:required("SMTP_FROM"),
      requireTLS:production||process.env.SMTP_REQUIRE_TLS==="true"
    });
  if(production)await delivery.verify();
  const identity=new IdentityApplicationService(
    identityRepository,new PostgresChallengeRepository(pool),new Argon2idPasswordHasher(),
    new PostgresSessionService(pool,secret,Number(process.env.ACCESS_TOKEN_TTL_SECONDS??900),Number(process.env.REFRESH_TOKEN_TTL_DAYS??30)),
    delivery,new PostgresRateLimiter(pool),organizationRepository,
    Number(process.env.RECOVERY_CHALLENGE_TTL_SECONDS??600)*1000,challengePepper
  );
  const organizations=new OrganizationApplicationService(organizationRepository);
  const subscriptions=new SubscriptionApplicationService(new PostgresSubscriptionRepository(pool),new DisabledBillingGateway());
  const handler=createMyfinApiHandler(composeMyfinBackendServices(identity,organizations,subscriptions));
  const allowedOrigins=new Set(originValues);
  const server=createServer(async(req,res)=>{
    const origin=req.headers.origin;
    if(origin&&allowedOrigins.size>0&&!allowedOrigins.has(origin)){res.writeHead(403,{"content-type":"application/json","cache-control":"no-store"});res.end(JSON.stringify({error:"ORIGIN_NOT_ALLOWED"}));return;}
    if(req.method==="OPTIONS"){
      if(origin&&allowedOrigins.has(origin))res.setHeader("access-control-allow-origin",origin);
      res.setHeader("vary","Origin");res.setHeader("access-control-allow-methods","GET,POST,PATCH,OPTIONS");
      res.setHeader("access-control-allow-headers","authorization,content-type,x-request-id,x-device-id");
      res.writeHead(204);res.end();return;
    }
    try {
      if(req.url==="/health"&&req.method==="GET"){res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"});res.end(JSON.stringify({status:"ok",service:"myfin-api"}));return;}
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){const part=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=part.length;if(size>1024*1024){res.writeHead(413,{"content-type":"application/json"});res.end(JSON.stringify({error:"REQUEST_TOO_LARGE"}));return;}chunks.push(part);}
      const headers=new Headers();
      for(const [key,value] of Object.entries(req.headers)){if(Array.isArray(value))headers.set(key,value.join(","));else if(value!==undefined)headers.set(key,value);}
      const method=req.method??"GET",hasBody=method!=="GET"&&method!=="HEAD";
      const request=new Request(new URL(req.url??"/","http://127.0.0.1"),{method,headers,...(hasBody?{body:Buffer.concat(chunks).toString("utf8")}:{})});
      const response=await handler(request);
      const responseHeaders=Object.fromEntries(response.headers.entries());
      responseHeaders["x-content-type-options"]="nosniff";
      responseHeaders["referrer-policy"]="no-referrer";
      responseHeaders["cache-control"]="no-store";
      if(origin&&allowedOrigins.has(origin)){responseHeaders["access-control-allow-origin"]=origin;responseHeaders["vary"]="Origin";}
      if(production)responseHeaders["strict-transport-security"]="max-age=31536000; includeSubDomains";
      res.writeHead(response.status,responseHeaders);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch(error) {
      const requestId=String(req.headers["x-request-id"]??"").slice(0,128);
      res.writeHead(500,{"content-type":"application/json","cache-control":"no-store","x-content-type-options":"nosniff"});
      res.end(JSON.stringify({ok:false,error:{code:"INTERNAL_ERROR",message:"The request could not be completed.",requestId,retryable:true}}));
      process.stderr.write("MYFIN_API_REQUEST_FAILURE "+(error instanceof Error?error.message:"unknown")+"\\n");
    }
  });
  const host=process.env.API_HOST??"0.0.0.0",port=Number(process.env.PORT??process.env.API_PORT??8080);
  server.listen(port,host,()=>process.stdout.write("MYFIN API listening on "+host+":"+port+"\\n"));
  const shutdown=()=>server.close(()=>{delivery.close();void pool.end().finally(()=>process.exit(0));});
  process.on("SIGTERM",shutdown);process.on("SIGINT",shutdown);
}
main().catch(error=>{process.stderr.write("MYFIN_API_STARTUP_FAILURE "+(error instanceof Error?error.message:"unknown")+"\\n");process.exit(1);});
