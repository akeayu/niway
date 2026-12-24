import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, type SqliteDatabase } from "../src/storage/sqlite.js";
import type { AsyncSqliteDatabase, SqlValue } from "../src/storage/capacitor.js";
import { CapacitorSqliteAccountingRepository, evaluateAccountingPostingGuards, NodeSqliteAccountingRepository } from "../src/accounting/sqlite-repository.js";
import type { AccountingJournalCommand, AccountingScope } from "../src/accounting/contracts.js";

const scope:AccountingScope={workspaceId:"workspace-1",legalEntityId:"legacy-entity-1",accountingBookId:"book-1"};
const command:AccountingJournalCommand={
 schemaVersion:1,commandId:"command-guard-1",idempotencyKey:"accounting-guard-01",scope,
 effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",
 calendarInput:{system:"GREGORIAN",algorithmVersion:"gc-iso-1"},
 source:{module:"manual",recordType:"journal",recordId:"source-1"},actorId:"maker-1",lines:[]
};
class CapacitorTestDatabase implements AsyncSqliteDatabase {
 constructor(private readonly native:DatabaseSync){}
 async execute(sql:string){this.native.exec(sql);}
 async run(sql:string,values:readonly SqlValue[]=[]){const r=this.native.prepare(sql).run(...values);return {changes:Number(r.changes)};}
 async query<T extends object>(sql:string,values:readonly SqlValue[]=[]){return this.native.prepare(sql).all(...values) as T[];}
 async transaction<T>(work:(db:AsyncSqliteDatabase)=>Promise<T>):Promise<T>{
  this.native.exec("BEGIN IMMEDIATE");try{const result=await work(this);this.native.exec("COMMIT");return result;}catch(e){this.native.exec("ROLLBACK");throw e;}
 }
 async close(){this.native.close();}
}
describe.each(["node","capacitor"] as const)("AccountingUnitOfWork %s adapter",kind=>{
 let native:DatabaseSync;
 let repository:NodeSqliteAccountingRepository|CapacitorSqliteAccountingRepository;
 beforeEach(async()=>{
  native=new DatabaseSync(":memory:");
  const load=async(id:string)=>({id,sql:await readFile(new URL("../migrations/"+id,import.meta.url),"utf8")});
  applyMigrations(native as unknown as SqliteDatabase,await Promise.all(["001_finance_and_outbox.sql","003_finance_command_receipts.sql","008_accounting_audit_events.sql","009_legacy_entity_book_mapping.sql","010_accounting_uow_and_posting_guards.sql"].map(load)));
  native.prepare("INSERT INTO entities(id,display_name,base_currency,created_at) VALUES(?,?,?,?)").run("legacy-entity-1","Synthetic entity","ETB","2026-01-01T00:00:00Z");
  repository=kind==="node"?new NodeSqliteAccountingRepository(native as unknown as SqliteDatabase):new CapacitorSqliteAccountingRepository(new CapacitorTestDatabase(native));
 });
 afterEach(()=>native.close());
 it("persists and retrieves currency, FX and verified legacy mapping idempotently",async()=>{
  await repository.transaction(async u=>{
   const currency={currency:"ETB" as any,version:"etb-v1",scale:2,roundingMode:"half_even" as const,effectiveFrom:"2026-01-01"};
   expect(await u.insertCurrencyPolicy(currency)).toBe("inserted");
   expect(await u.insertCurrencyPolicy(currency)).toBe("duplicate");
   expect(await u.findCurrencyPolicy("ETB" as any,"etb-v1")).toEqual(currency);
   const fx={id:"fx-usd-etb-1",baseCurrency:"USD" as any,quoteCurrency:"ETB" as any,numerator:"125",denominator:"1",source:"approved-rate-source",observedAt:"2026-12-24T09:00:00Z",capturedAt:"2026-12-24T09:01:00Z"};
   expect(await u.insertExchangeRateSnapshot(fx)).toBe("inserted");
   expect(await u.insertExchangeRateSnapshot(fx)).toBe("duplicate");
   expect(await u.findExchangeRateSnapshot(fx.id)).toEqual(fx);
   const mapping={legacyEntityId:"legacy-entity-1",scope,mappingVersion:"map-v1",verifiedAt:"2026-12-24T10:00:00Z",verifiedBy:"owner-1"};
   expect(await u.insertLegacyEntityBookMapping(mapping)).toBe("inserted");
   expect(await u.insertLegacyEntityBookMapping(mapping)).toBe("duplicate");
   expect(await u.findLegacyEntityBookMapping(mapping.legacyEntityId)).toEqual(mapping);
  });
 });
 it("fails closed for missing/closed fiscal periods and missing approval policy",async()=>{
  await expect(repository.transaction(u=>evaluateAccountingPostingGuards(u,command))).rejects.toThrow(/No fiscal period/);
  await repository.transaction(async u=>u.insertFiscalPeriod({periodId:"period-1",scope,startDate:"2026-01-01",endDate:"2026-12-31",status:"closed",version:1,updatedAt:"2026-12-24T10:00:00Z"}));
  await expect(repository.transaction(u=>evaluateAccountingPostingGuards(u,command))).rejects.toThrow(/closed/);
  await repository.transaction(async u=>u.insertFiscalPeriod({periodId:"period-open-prior-year",scope,startDate:"2025-01-01",endDate:"2025-12-31",status:"open",version:1,updatedAt:"2025-12-24T10:00:00Z"}));
  await expect(repository.transaction(u=>evaluateAccountingPostingGuards(u,{...command,effectiveDate:"2025-12-24"}))).rejects.toThrow(/No effective approval policy/);
 });
 it("requires distinct maker-checker approvals and blocks rejected commands",async()=>{
  await repository.transaction(async u=>{
   await u.insertFiscalPeriod({periodId:"period-open",scope,startDate:"2026-01-01",endDate:"2026-12-31",status:"open",version:1,updatedAt:"2026-12-24T10:00:00Z"});
   await u.insertApprovalPolicy({policyId:"policy-1",version:"v1",scope,requireMakerChecker:true,minimumApprovals:2,allowSelfApproval:false,effectiveFrom:"2026-01-01"});
   await u.insertApprovalDecision({decisionId:"decision-maker",commandId:command.commandId,actorId:"maker-1",outcome:"approved",reason:"self",decidedAt:"2026-12-24T10:01:00Z",policyVersion:"v1"});
   await u.insertApprovalDecision({decisionId:"decision-one",commandId:command.commandId,actorId:"checker-1",outcome:"approved",reason:"reviewed",decidedAt:"2026-12-24T10:02:00Z",policyVersion:"v1"});
   const pending=await evaluateAccountingPostingGuards(u,command);
   expect(pending.status).toBe("pending_approval");
   await u.insertApprovalDecision({decisionId:"decision-two",commandId:command.commandId,actorId:"checker-2",outcome:"approved",reason:"reviewed",decidedAt:"2026-12-24T10:03:00Z",policyVersion:"v1"});
   expect((await evaluateAccountingPostingGuards(u,command)).status).toBe("ready");
   await u.insertApprovalDecision({decisionId:"decision-reject",commandId:command.commandId,actorId:"checker-3",outcome:"rejected",reason:"policy breach",decidedAt:"2026-12-24T10:04:00Z",policyVersion:"v1"});
   await expect(evaluateAccountingPostingGuards(u,command)).rejects.toThrow(/rejected/);
  });
 });
 it("rolls back every UoW write when the caller aborts",async()=>{
  await expect(repository.transaction(async u=>{
   await u.insertCurrencyPolicy({currency:"ETB" as any,version:"rollback-v1",scale:2,roundingMode:"half_up",effectiveFrom:"2026-01-01"});
   throw new Error("injected abort");
  })).rejects.toThrow("injected abort");
  await repository.transaction(async u=>expect(await u.findCurrencyPolicy("ETB" as any,"rollback-v1")).toBeNull());
 });
});
