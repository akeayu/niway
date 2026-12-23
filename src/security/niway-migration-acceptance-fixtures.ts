import { CapacitorSQLite } from "@capacitor-community/sqlite";
import { AndroidKeystoreSecretProvider, emitNativeSmokeMarker, type RecoveryEnvelopeV1 } from "./android-keystore.js";
import { AndroidLocalOwnerVault } from "./android-owner-vault.js";
import { CapacitorSqliteDatabase, applyAsyncMigrations, type AsyncSqlMigration } from "../storage/capacitor.js";
import { AndroidNiwayMigrationAdapter, writeNiwayAcceptanceFixtureToDownloads } from "./niway-migration-android.js";
import { NiwayMigrationService, type MigrationDatabaseSource, type MigrationSourcePort } from "./niway-migration.js";

const PASS = "NIWAY-CI-Migration-Passphrase-2026";
const PERSONAL = "myfin_finance_v2";
const BUSINESS = "myfin_business_0123456789abcdef0123456789abcdef";

import { niwayAcceptanceFixtureDatabasePlan } from "./niway-acceptance-fixture-plan.js";

function b64(bytes:Uint8Array):string { let raw=""; for(const byte of bytes) raw+=String.fromCharCode(byte); return btoa(raw); }
async function createV1Fixture(recovery:RecoveryEnvelopeV1,expData:string):Promise<string>{
  const payload={magic:"MYFIN-ENCRYPTED-BACKUP",version:1,database:PERSONAL,createdAt:"2026-12-17T00:00:00.000Z",recovery,sqliteExport:{expData}};
  const salt=new Uint8Array(16).fill(17),iv=new Uint8Array(12).fill(29);
  const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(PASS),"PBKDF2",false,["deriveKey"]);
  const key=await crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},material,{name:"AES-GCM",length:256},false,["encrypt"]);
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(payload)));
  return JSON.stringify({magic:"MYFIN-ENCRYPTED-BACKUP",version:1,kdf:"PBKDF2-HMAC-SHA256",iterations:600000,cipher:"AES-256-GCM",salt:b64(salt),iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))});
}
async function inventory(db:CapacitorSqliteDatabase,database:string):Promise<MigrationDatabaseSource>{
  const migrations=await db.query<{id:string;checksum:string}>("SELECT id,checksum FROM schema_migrations ORDER BY id");
  const tables=await db.query<{name:string}>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  const tableCounts:Record<string,number>={};
  for(const table of tables){const rows=await db.query<{count:number}>("SELECT COUNT(*) AS count FROM \""+table.name.replaceAll('"','""')+"\"");tableCounts[table.name]=Number(rows[0]?.count??0);}
  return {database,schemaVersion:Math.max(1,...migrations.map(x=>Number(x.id.slice(0,3)))),migrations,tableCounts};
}

/** Builds authentic encrypted SQLite export fixtures on the Android device using its real Keystore. */
export async function prepareNiwayMigrationAcceptanceFixtures(migrations:readonly AsyncSqlMigration[]):Promise<void>{
  if(!/android/i.test(navigator.userAgent))throw new Error("Android acceptance fixture generation requires native Android.");
  const ownerVault=new AndroidLocalOwnerVault();
  if(await ownerVault.hasOwner())throw new Error("Acceptance emulator already contains an owner; refusing to reuse unknown credentials.");
  const ownerSession=await ownerVault.enroll({
    displayName:"NIWAY CI Owner",
    locale:"am",
    unlockCredential:"NIWAY-CI-Owner-Unlock-2026"
  });
  if(!ownerSession.owner?.ownerId || !(await ownerVault.isUnlocked()))
    throw new Error("Synthetic CI owner enrollment did not establish an unlocked native owner session.");
  await ownerVault.recordAcceptanceMarker("NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS");
  const keys=new AndroidKeystoreSecretProvider();
  await keys.enableAcceptanceFixtureMode();
  const adapter=new AndroidNiwayMigrationAdapter(keys);
  const fixturePlan=niwayAcceptanceFixtureDatabasePlan();
  const names=fixturePlan.map(item=>item.targetDatabase);
  const exported=new Map<string,{expData:string;recovery:RecoveryEnvelopeV1;inventory:MigrationDatabaseSource}>();
  const fixtureKeyFingerprints=new Set<string>();
  try{
    for(const {targetDatabase,sourceDatabase} of fixturePlan){
      const db=await CapacitorSqliteDatabase.open({database:sourceDatabase,encrypted:true,encryptionSecretProvider:keys,version:1});
      const sourceKey=await keys.getOrCreateSecret(sourceDatabase);
      const keyBytes=Uint8Array.from(atob(sourceKey),char=>char.charCodeAt(0));
      const keyDigest=await crypto.subtle.digest("SHA-256",keyBytes);
      const keyFingerprint=Array.from(new Uint8Array(keyDigest),byte=>byte.toString(16).padStart(2,"0")).join("");
      if(fixtureKeyFingerprints.has(keyFingerprint))
        throw new Error("Independent NIWAY acceptance databases unexpectedly share one SQLCipher key.");
      fixtureKeyFingerprints.add(keyFingerprint);
      try{
        await applyAsyncMigrations(db,migrations);
        await db.run("CREATE TABLE IF NOT EXISTS niway_acceptance_fixture (fixture_id TEXT PRIMARY KEY, marker TEXT NOT NULL)");
        await db.run("INSERT OR REPLACE INTO niway_acceptance_fixture(fixture_id,marker) VALUES(?,?)",["fixture-"+targetDatabase,"synthetic-ci-only"]);
        // The postinstall SQLite export patch rewrites this exact disposable source alias to targetDatabase
        // before encrypting expData, so importFromJson creates the intended restore target without reusing a production database.
        const [inv,backup,recovery]=await Promise.all([inventory(db,targetDatabase),adapter.exportEncryptedDatabase(sourceDatabase),adapter.exportRecoveryEnvelope(sourceDatabase,PASS)]);
        exported.set(targetDatabase,{expData:backup.expData,recovery,inventory:inv});
        // The source is a disposable CI-only name, never a NIWAY target name.
        // Delete while the native connection is registered, then close it.
        await (CapacitorSQLite as unknown as {deleteDatabase(options:{database:string}):Promise<void>}).deleteDatabase({database:sourceDatabase});
      }finally{await db.close();}
    }
    const personal=exported.get(PERSONAL)!;
    const v1=await createV1Fixture(personal.recovery,personal.expData);
    const source:MigrationSourcePort={
      listDatabases:async()=>names.map(name=>exported.get(name)!.inventory),
      exportEncryptedDatabase:async database=>({expData:exported.get(database)!.expData}),
      exportRecoveryEnvelope:async(database)=>exported.get(database)!.recovery,
      exportOwnerMetadata:async()=>({ownerId:"niway-ci-owner-v1",locale:"am",calendarSystem:"ETHIOPIAN"})
    };
    const v2=await new NiwayMigrationService(source).exportBundle(PASS);
    for(const [fileName,content] of [["niway-acceptance-v1.json",v1],["niway-acceptance-v2.json",v2]] as const){
      const result=await writeNiwayAcceptanceFixtureToDownloads({fileName,content});
      if(!result.saved||result.bytes!==new TextEncoder().encode(content).length)throw new Error("Android did not persist the complete "+fileName+" fixture.");
    }
    await (CapacitorSQLite as unknown as {clearEncryptionSecret():Promise<void>}).clearEncryptionSecret().catch(()=>undefined);
  }catch(error){
    await (CapacitorSQLite as unknown as {clearEncryptionSecret():Promise<void>}).clearEncryptionSecret().catch(()=>undefined);
    throw error;
  }
  if(fixtureKeyFingerprints.size!==fixturePlan.length)
    throw new Error("NIWAY acceptance fixture did not prove one independent SQLCipher key per database.");
  await emitNativeSmokeMarker("NIWAY_MIGRATION_DATABASE_KEYS_DISTINCT:PASS");
  console.info("NIWAY_MIGRATION_FIXTURES_READY:PASS");
}
