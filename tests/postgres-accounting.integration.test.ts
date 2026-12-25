import { afterAll,beforeAll,describe,expect,it } from "vitest";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { PostgresAccountingRepository } from "../src/accounting/postgres-repository.js";
import { postAccountingJournalCommand } from "../src/accounting/posting-service.js";
import type { AccountingJournalCommand,AccountingScope } from "../src/accounting/contracts.js";
import type { CurrencyCode } from "../src/domain/money.js";

const enabled=Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("PostgreSQL canonical accounting UoW integration",()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL});
 const repo=new PostgresAccountingRepository(pool);
 const scope:AccountingScope={workspaceId:"pg-uow-workspace",legalEntityId:"pg-uow-entity",accountingBookId:"pg-uow-book"};
 const effectiveDate="2026-12-24",now="2026-12-24T10:00:00.000Z";
 const command=(id:string,actor="pg-maker"):AccountingJournalCommand=>({
  schemaVersion:1,commandId:id,idempotencyKey:"pg-idem-"+id,scope,effectiveDate,recordedAt:now,
  calendarInput:{system:"GREGORIAN",algorithmVersion:"gc-iso-1"},
  source:{module:"integration",recordType:"journal",recordId:id},actorId:actor,
  lines:[
   {accountId:"pg-cash",transactionDebit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1200"},transactionCredit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"0"},functionalDebit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1200"},functionalCredit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"0"},dimensions:{account:"cash"}},
   {accountId:"pg-revenue",transactionDebit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"0"},transactionCredit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1200"},functionalDebit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"0"},functionalCredit:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1200"},dimensions:{account:"revenue"}}
  ]
 });
 beforeAll(async()=>{
  const sql=await readFile(new URL("../backend/migrations/003_accounting_uow_postgres.sql",import.meta.url),"utf8");
  await pool.query(sql);
  await pool.query("DELETE FROM accounting_uow_audit_events WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_outbox_events WHERE aggregate_id LIKE 'pg-uow-%'");
  await pool.query("DELETE FROM accounting_posted_journals WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_command_receipts WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_approval_decisions WHERE command_id LIKE 'pg-uow-%'");
  await pool.query("DELETE FROM accounting_fiscal_periods WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_approval_policies WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_currency_policies WHERE currency='ETB' AND version='etb-v1'");
  await pool.query("DELETE FROM accounting_legacy_entity_book_mappings WHERE legacy_entity_id='pg-uow-legacy'");
  await pool.query("DELETE FROM accounts WHERE id IN ('pg-cash','pg-revenue')");
  await pool.query("DELETE FROM entities WHERE id='pg-uow-legacy'");
  await pool.query("INSERT INTO entities(id,base_currency) VALUES('pg-uow-legacy','ETB')");
  await pool.query("INSERT INTO accounts(id,entity_id,currency,is_active,is_posting) VALUES('pg-cash','pg-uow-legacy','ETB',1,1),('pg-revenue','pg-uow-legacy','ETB',1,1)");
  await repo.transaction(async u=>{
   await u.insertLegacyEntityBookMapping({legacyEntityId:"pg-uow-legacy",scope,mappingVersion:"v1",verifiedAt:now,verifiedBy:"pg-verifier"});
   await u.insertCurrencyPolicy({currency:"ETB" as CurrencyCode,version:"etb-v1",scale:2,roundingMode:"half_up",effectiveFrom:"2020-01-01"});
   await u.insertFiscalPeriod({periodId:"pg-uow-period",scope,startDate:"2026-01-01",endDate:"2026-12-31",status:"open",version:1,updatedAt:now});
   await u.insertApprovalPolicy({policyId:"pg-uow-policy",version:"v1",scope,requireMakerChecker:true,minimumApprovals:1,allowSelfApproval:false,effectiveFrom:"2020-01-01"});
  });
 },30000);
 afterAll(async()=>{await pool.end();});
 it("keeps approval, receipt, journal, audit and outbox in the same PostgreSQL transaction",async()=>{
  const c=command("pg-uow-atomic");
  const pending=await postAccountingJournalCommand(repo,c,()=>now,{legacyEntityId:"pg-uow-legacy"});
  expect(pending.status).toBe("pending_approval");
  let counts=await pool.query("SELECT (SELECT count(*) FROM accounting_command_receipts WHERE command_id=$1) receipts,(SELECT count(*) FROM accounting_posted_journals WHERE idempotency_key=$2) journals,(SELECT count(*) FROM accounting_uow_audit_events WHERE aggregate_id=$1) audits,(SELECT count(*) FROM accounting_outbox_events WHERE aggregate_id=$1) outbox",[c.commandId,c.idempotencyKey]);
  expect(counts.rows[0]).toMatchObject({receipts:"1",journals:"0",audits:"1",outbox:"1"});
  await repo.transaction(async u=>{await u.insertApprovalDecision({decisionId:"pg-uow-decision",commandId:c.commandId,actorId:"pg-checker",outcome:"approved",reason:"independent checker",decidedAt:now,policyVersion:"v1"});});
  const posted=await postAccountingJournalCommand(repo,c,()=>now,{legacyEntityId:"pg-uow-legacy"});
  expect(posted.status).toBe("posted");
  counts=await pool.query("SELECT (SELECT count(*) FROM accounting_command_receipts WHERE command_id=$1 AND status='posted') receipts,(SELECT count(*) FROM accounting_posted_journals WHERE idempotency_key=$2) journals,(SELECT count(*) FROM accounting_uow_audit_events WHERE aggregate_id IN ($1,$3)) audits,(SELECT count(*) FROM accounting_outbox_events WHERE aggregate_id IN ($1,$4)) outbox",[c.commandId,c.idempotencyKey,"journal-"+c.commandId,"journal-"+c.commandId]);
  expect(counts.rows[0]).toMatchObject({receipts:"1",journals:"1",audits:"2",outbox:"2"});
  const replay=await postAccountingJournalCommand(repo,c,()=>now,{legacyEntityId:"pg-uow-legacy"});
  expect(replay.status).toBe("duplicate");
 });
 it("rolls back every posting side effect when the caller aborts the transaction",async()=>{
  const c=command("pg-uow-rollback","pg-rollback-maker");
  await expect(repo.transaction(async u=>{
   const {postAccountingJournalCommandInUnit}=await import("../src/accounting/posting-service.js");
   await u.insertApprovalDecision({decisionId:"pg-uow-rollback-decision",commandId:c.commandId,actorId:"pg-rollback-checker",outcome:"approved",reason:"preapproved",decidedAt:now,policyVersion:"v1"});
   await postAccountingJournalCommandInUnit(u,c,()=>now,{legacyEntityId:"pg-uow-legacy"});
   throw new Error("injected outer transaction failure");
  })).rejects.toThrow("injected outer transaction failure");
  const counts=await pool.query("SELECT (SELECT count(*) FROM accounting_command_receipts WHERE command_id=$1) receipts,(SELECT count(*) FROM accounting_posted_journals WHERE idempotency_key=$2) journals,(SELECT count(*) FROM accounting_uow_audit_events WHERE aggregate_id=$1) audits,(SELECT count(*) FROM accounting_outbox_events WHERE aggregate_id=$1) outbox,(SELECT count(*) FROM accounting_approval_decisions WHERE command_id=$1) decisions",[c.commandId,c.idempotencyKey]);
  expect(counts.rows[0]).toMatchObject({receipts:"0",journals:"0",audits:"0",outbox:"0",decisions:"0"});
 });
 it("fails closed for a closed fiscal period without persisting a receipt or journal",async()=>{
  await pool.query("UPDATE accounting_fiscal_periods SET status='closed' WHERE period_id='pg-uow-period'");
  const c=command("pg-uow-closed");
  await expect(postAccountingJournalCommand(repo,c,()=>now,{legacyEntityId:"pg-uow-legacy"})).rejects.toThrow(/fiscal period is closed/i);
  const r=await pool.query("SELECT count(*)::text count FROM accounting_command_receipts WHERE command_id=$1",[c.commandId]);
  expect(r.rows[0]?.count).toBe("0");
  await pool.query("UPDATE accounting_fiscal_periods SET status='open' WHERE period_id='pg-uow-period'");
 });
});
