import { Capacitor, registerPlugin } from "@capacitor/core";
import { CapacitorSqliteDatabase, applyAsyncMigrations } from "../src/storage/capacitor.js";
import { AndroidKeystoreSecretProvider } from "../src/security/android-keystore.js";
import { FinanceService } from "../src/finance/finance-service.js";
import migration001 from "../migrations/001_finance_and_outbox.sql?raw";
import migration002 from "../migrations/002_outbox_leases.sql?raw";
import migration003 from "../migrations/003_finance_command_receipts.sql?raw";

type SmokeMarker = { emit(options:{message:string}):Promise<void> };
const marker=registerPlugin<SmokeMarker>("MyfinSmokeMarker");
const status=document.querySelector<HTMLPreElement>("#status");
async function emit(message:string):Promise<void>{
  if(status)status.textContent=message;
  await marker.emit({message});
}
async function fail(message:string):Promise<never>{
  await emit("MYFIN_FINANCE_PERSISTENCE:FAIL "+message);
  throw new Error(message);
}

async function run():Promise<void>{
  await emit("MYFIN_FINANCE_PERSISTENCE:BOOT");
  if(!Capacitor.isNativePlatform()||Capacitor.getPlatform()!=="android")await fail("Native Android runtime required.");
  const keyVault=new AndroidKeystoreSecretProvider();
  const db=await CapacitorSqliteDatabase.open({
    database:"myfin_finance",encrypted:true,encryptionSecretProvider:keyVault,version:1
  });
  try{
    await applyAsyncMigrations(db,[
      {id:"001_finance_and_outbox.sql",sql:migration001},
      {id:"002_outbox_leases.sql",sql:migration002},
      {id:"003_finance_command_receipts.sql",sql:migration003}
    ]);
    const service=new FinanceService(db);
    await service.initialize();
    const recovery=await service.recoverPendingTransactions();
    if(recovery.failed!==0)await fail("Pending command recovery failed.");
    const cash=(await service.listAccounts("personal")).find(account=>account.accountType==="asset");
    if(!cash)await fail("Seeded personal cash account is missing.");
    const idempotencyKey="android-persistence-replay-v1";
    const input={
      entityId:"personal" as const,type:"income" as const,amount:"12.34",
      currency:"ETB",accountId:cash.id,category:"Android persistence",note:"Synthetic restart verification",
      effectiveDate:"2026-12-12",idempotencyKey
    };
    const existing=await db.query<{count:number}>(
      "SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'",[idempotencyKey]
    );
    const before=Number(existing[0]?.count??0);
    if(before===0){
      const first=await service.recordTransaction(input);
      const retry=await service.recordTransaction(input);
      if(first.id!==retry.id)await fail("In-process retry returned a different journal ID.");
      const count=await db.query<{count:number}>(
        "SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'",[idempotencyKey]
      );
      if(Number(count[0]?.count)!==1)await fail("In-process replay created duplicate journal entries.");
      const receipt=await db.query<{status:string;journal_entry_id:string}>(
        "SELECT status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",[idempotencyKey]
      );
      if(receipt[0]?.status!=="posted"||receipt[0]?.journal_entry_id!==first.id)await fail("Durable command receipt is not posted.");
      const balance=await db.query<{debits:string;credits:string}>(
        "SELECT CAST(SUM(debit_minor) AS TEXT) AS debits,CAST(SUM(credit_minor) AS TEXT) AS credits FROM journal_lines WHERE journal_entry_id=?",[first.id]
      );
      if(balance[0]?.debits!==balance[0]?.credits||balance[0]?.debits!=="1234")await fail("Persisted journal is not balanced at the expected minor-unit amount.");
      await emit("MYFIN_FINANCE_PERSISTENCE:FIRST_INSTALL_PASS journal="+first.id);
    }else if(before===1){
      const prior=await db.query<{id:string}>(
        "SELECT id FROM journal_entries WHERE idempotency_key=? AND status='posted'",[idempotencyKey]
      );
      const replay=await service.recordTransaction(input);
      if(replay.id!==prior[0]?.id)await fail("Restart replay did not return the original journal.");
      const count=await db.query<{count:number}>(
        "SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'",[idempotencyKey]
      );
      if(Number(count[0]?.count)!==1)await fail("Process-restart replay created a duplicate journal.");
      const receipt=await db.query<{status:string;journal_entry_id:string}>(
        "SELECT status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",[idempotencyKey]
      );
      if(receipt[0]?.status!=="posted"||receipt[0]?.journal_entry_id!==replay.id)await fail("Restart did not preserve the durable posted receipt.");
      await emit("MYFIN_FINANCE_PERSISTENCE:PROCESS_RESTART_PASS journal="+replay.id);
    }else{
      await fail("Unexpected pre-existing synthetic journal count: "+before);
    }
  }finally{
    await db.close();
  }
}

void run().catch(async error=>{
  const message=error instanceof Error?error.message:"unknown runtime failure";
  try{await emit("MYFIN_FINANCE_PERSISTENCE:FAIL "+message);}catch{}
});
