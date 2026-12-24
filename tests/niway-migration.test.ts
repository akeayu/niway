import { describe, expect, it, vi } from "vitest";
import { NiwayMigrationService, type MigrationSourcePort, type MigrationTargetPort } from "../src/security/niway-migration.js";
import type { RecoveryEnvelopeV1 } from "../src/security/android-keystore.js";
const passphrase = "correct-horse-battery-staple";
const recovery: RecoveryEnvelopeV1 = { version: 1, kdf: "PBKDF2-HMAC-SHA256", iterations: 600000, salt: "AAAAAAAAAAAAAAAAAAAAAA==", iv: "AAAAAAAAAAAAAAAA", ciphertext: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
const inventory = [
 { database:"myfin_finance_v2",schemaVersion:7,migrations:[{id:"001_finance_and_outbox.sql",checksum:"a".repeat(64)}],tableCounts:{accounts:3,journal_entries:8} },
 { database:"myfin_business_0123456789abcdef0123456789abcdef",schemaVersion:7,migrations:[{id:"001_finance_and_outbox.sql",checksum:"a".repeat(64)}],tableCounts:{accounts:2,journal_entries:4} }
] as const;

async function createV1Backup(database="myfin_finance_v2"): Promise<string> {
 const payload={magic:"MYFIN-ENCRYPTED-BACKUP",version:1,database,createdAt:"2026-12-16T00:00:00.000Z",recovery,sqliteExport:{expData:"c2FtcGxlLWVuY3J5cHRlZC1zcWxpdGUtZXhwb3J0LWRhdGE="}};
 const salt=new Uint8Array(16).fill(7),iv=new Uint8Array(12).fill(9);
 const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(passphrase),"PBKDF2",false,["deriveKey"]);
 const key=await crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},material,{name:"AES-GCM",length:256},false,["encrypt"]);
 const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(payload)));
 const base64=(bytes:Uint8Array)=>{let binary="";for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary)};
 return JSON.stringify({magic:"MYFIN-ENCRYPTED-BACKUP",version:1,kdf:"PBKDF2-HMAC-SHA256",iterations:600000,cipher:"AES-256-GCM",salt:base64(salt),iv:base64(iv),ciphertext:base64(new Uint8Array(ciphertext))});
}

function sourceHarness(): MigrationSourcePort {
 return { listDatabases:vi.fn(async()=>inventory),exportEncryptedDatabase:vi.fn(async()=>({expData:"c2FtcGxlLWVuY3J5cHRlZC1zcWxpdGUtZXhwb3J0LWRhdGE="})),exportRecoveryEnvelope:vi.fn(async()=>recovery),exportOwnerMetadata:vi.fn(async()=>({ownerId:"owner-1",locale:"am",calendar:"ETHIOPIAN"})) };
}
function targetHarness() {
 const restored=new Set<string>();
 const databaseKeys=new Map<string,string>();
 let staging: {bundleId:string;status:"IMPORTING"|"PROMOTED"|"ROLLED_BACK"|"SKIPPED";databases:readonly string[];verified:readonly string[]} | null=null;
 const target:MigrationTargetPort={
  hasDatabase:vi.fn(async name=>restored.has(name)),
  getStagingState:vi.fn(async()=>staging),
  beginStaging:vi.fn(async(bundleId,databases)=>{staging={bundleId,status:"IMPORTING",databases:[...databases],verified:[]}}),
  markDatabaseVerified:vi.fn(async(bundleId,database)=>{if(!staging||staging.bundleId!==bundleId)throw new Error("missing stage");staging={...staging,verified:[...new Set([...staging.verified,database])]}}),
  restoreRecoveryEnvelope:vi.fn(async(database)=>{databaseKeys.set(database,"key:"+database)}),
  importEncryptedDatabase:vi.fn(async name=>{if(databaseKeys.get(name)!=="key:"+name)throw new Error("database-scoped key mismatch: "+name);restored.add(name)}),
  verifyDatabase:vi.fn(async name=>{if(databaseKeys.get(name)!=="key:"+name)throw new Error("independent key verification failed: "+name);const expected=inventory.find(x=>x.database===name)!;return {cipherIntegrityErrorRows:0,sqliteIntegrityResult:"ok",schemaVersion:expected.schemaVersion,migrations:expected.migrations,tableCounts:expected.tableCounts}}),
  promoteStaging:vi.fn(async(bundleId)=>{if(!staging||staging.bundleId!==bundleId||staging.verified.length!==staging.databases.length)throw new Error("incomplete");staging={...staging,status:"PROMOTED"}}),
  rollbackStaging:vi.fn(async()=>{restored.clear();if(staging)staging={...staging,status:"ROLLED_BACK"}})
 };
 return {target,restored,databaseKeys,get staging(){return staging}};
}
describe("NIWAY encrypted V2 migration bundle",()=>{

 it("repairs a promoted V2 migration if one staged database is later missing",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target,restored}=targetHarness();
  const service=new NiwayMigrationService(undefined,target);
  await service.importBundle(serialized,passphrase);
  restored.delete(inventory[1].database);
  const repaired=await service.importBundle(serialized,passphrase);
  expect(repaired.restoredDatabases).toHaveLength(2);
  expect(restored.size).toBe(2);
  expect(target.beginStaging).toHaveBeenCalledTimes(2);
  expect(target.promoteStaging).toHaveBeenCalledTimes(2);
 });

 it("does not re-trigger interruption injection when resuming an already verified database",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target,restored}=targetHarness();
  const firstAttempt:string[]=[];
  const interrupted=new NiwayMigrationService(undefined,target,async database=>{
   firstAttempt.push(database);
   throw new Error("simulated process interruption after durable verification");
  });
  await expect(interrupted.importBundle(serialized,passphrase)).rejects.toThrow(/simulated process interruption/);
  expect(firstAttempt).toEqual([inventory[1].database]);
  expect((await target.getStagingState())?.verified).toEqual([inventory[1].database]);

  const resumedDatabases:string[]=[];
  const resumed=new NiwayMigrationService(undefined,target,async database=>{resumedDatabases.push(database);});
  const result=await resumed.importBundle(serialized,passphrase);
  expect(result.restoredDatabases).toHaveLength(2);
  expect(resumedDatabases).toEqual([inventory[0].database]);
  expect(restored.size).toBe(2);
  expect(target.promoteStaging).toHaveBeenCalledOnce();
 });
 

 it("restores sequential databases with isolated keys and rejects cross-database key reuse",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target,restored,databaseKeys}=targetHarness();
  const result=await new NiwayMigrationService(undefined,target).importBundle(serialized,passphrase);
  expect(result.restoredDatabases).toHaveLength(2);
  expect(restored.size).toBe(2);
  expect(databaseKeys.get(inventory[0].database)).toBe("key:"+inventory[0].database);
  expect(databaseKeys.get(inventory[1].database)).toBe("key:"+inventory[1].database);
  expect(databaseKeys.get(inventory[0].database)).not.toBe(databaseKeys.get(inventory[1].database));
  expect(target.verifyDatabase).toHaveBeenCalledTimes(2);
  expect(target.promoteStaging).toHaveBeenCalledOnce();
 });
 it("rejects a different database's key during independent integrity verification",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target,databaseKeys}=targetHarness();
  await new NiwayMigrationService(undefined,target).importBundle(serialized,passphrase);
  const personal=inventory[0].database,business=inventory[1].database;
  databaseKeys.set(personal,databaseKeys.get(business)!);
  await expect(target.verifyDatabase(personal)).rejects.toThrow(/independent key verification failed/);
 });
 it("imports the existing encrypted V1 personal backup through the durable NIWAY staging journal",async()=>{
  const serialized=await createV1Backup(),{target,restored}=targetHarness();
  const result=await new NiwayMigrationService(undefined,target).importLegacyV1Backup(serialized,passphrase);
  expect(result.restoredDatabases).toEqual(["myfin_finance_v2"]);
  expect(restored.has("myfin_finance_v2")).toBe(true);
  expect(target.restoreRecoveryEnvelope).toHaveBeenCalledOnce();
  expect(target.promoteStaging).toHaveBeenCalledOnce();
 });
 it("rejects wrong V1 passphrases and non-personal V1 database exports before staging",async()=>{
  const serialized=await createV1Backup(),{target}=targetHarness();
  await expect(new NiwayMigrationService(undefined,target).importLegacyV1Backup(serialized,"wrong-password")).rejects.toThrow(/authentication failed/);
  const business=await createV1Backup("myfin_business_0123456789abcdef0123456789abcdef");
  await expect(new NiwayMigrationService(undefined,target).importLegacyV1Backup(business,passphrase)).rejects.toThrow(/V2 bundle/);
  expect(target.beginStaging).not.toHaveBeenCalled();
 });

 it("exports and restores personal and business databases without plaintext exports",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),header=JSON.parse(serialized);
  expect(header).toMatchObject({magic:"NIWAY-MIGRATION-BUNDLE",version:2,sourceApplicationId:"com.myfin.app",targetApplicationId:"com.niway.app",cipher:"AES-256-GCM",iterations:600000});
  expect(serialized).not.toContain("owner-1");
  const {target,restored}=targetHarness();
  const result=await new NiwayMigrationService(undefined,target).importBundle(serialized,passphrase);
  expect(result.restoredDatabases).toEqual([...inventory].sort((a,b)=>a.database.localeCompare(b.database)).map(x=>x.database));expect(restored.size).toBe(2);
  expect(target.promoteStaging).toHaveBeenCalledOnce();expect(target.restoreRecoveryEnvelope).toHaveBeenCalledTimes(2);
 });
 it("rejects wrong passphrases and tampered authenticated headers before staging",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target}=targetHarness();
  await expect(new NiwayMigrationService(undefined,target).importBundle(serialized,"incorrect-passphrase")).rejects.toThrow(/authentication failed/);
  const changed=JSON.parse(serialized);changed.createdAt="2020-01-01T00:00:00.000Z";
  await expect(new NiwayMigrationService(undefined,target).importBundle(JSON.stringify(changed),passphrase)).rejects.toThrow(/authentication failed/);
  expect(target.beginStaging).not.toHaveBeenCalled();
 });
 it("refuses to overwrite any existing database before staging",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target}=targetHarness();
  (target.hasDatabase as ReturnType<typeof vi.fn>).mockImplementation(async name=>name===inventory[1].database);
  await expect(new NiwayMigrationService(undefined,target).importBundle(serialized,passphrase)).rejects.toThrow(/already exists/);
  expect(target.beginStaging).not.toHaveBeenCalled();expect(target.importEncryptedDatabase).not.toHaveBeenCalled();
 });
 it("keeps a durable incomplete journal when a staged database fails integrity",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),{target,restored}=targetHarness();
  (target.verifyDatabase as ReturnType<typeof vi.fn>).mockImplementation(async name=>({cipherIntegrityErrorRows:name===inventory[1].database?1:0,sqliteIntegrityResult:"ok",schemaVersion:7,migrations:inventory[0].migrations,tableCounts:inventory[0].tableCounts}));
  await expect(new NiwayMigrationService(undefined,target).importBundle(serialized,passphrase)).rejects.toThrow(/integrity or inventory/);
  expect(target.rollbackStaging).not.toHaveBeenCalled();expect(target.promoteStaging).not.toHaveBeenCalled();expect(restored.size).toBe(1);expect((await target.getStagingState())?.status).toBe("IMPORTING");
 });
 it("rejects unsupported versions and malformed cryptographic lengths",async()=>{
  const serialized=await new NiwayMigrationService(sourceHarness()).exportBundle(passphrase),header=JSON.parse(serialized),{target}=targetHarness();
  header.version=3;await expect(new NiwayMigrationService(undefined,target).importBundle(JSON.stringify(header),passphrase)).rejects.toThrow(/Unsupported/);
  header.version=2;header.nonce="AA==";await expect(new NiwayMigrationService(undefined,target).importBundle(JSON.stringify(header),passphrase)).rejects.toThrow(/lengths/);
  expect(target.beginStaging).not.toHaveBeenCalled();
 });
 it("requires a complete inventory including the personal database",async()=>{
  const source=sourceHarness();(source.listDatabases as ReturnType<typeof vi.fn>).mockResolvedValue([inventory[1]]);
  await expect(new NiwayMigrationService(source).exportBundle(passphrase)).rejects.toThrow(/personal database/);
 });
});
