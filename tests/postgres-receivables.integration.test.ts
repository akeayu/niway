import { afterAll,beforeAll,describe,expect,it } from "vitest";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { PostgresReceivablesRepository } from "../src/accounting/postgres-repository.js";
import { ReceivablesService } from "../src/accounting/receivables-service.js";
import type { AccountingScope } from "../src/accounting/contracts.js";
import type { CurrencyCode } from "../src/domain/money.js";

const enabled=Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("PostgreSQL AR/AP document persistence",()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL});
 const scope:AccountingScope={workspaceId:"pg-arap-workspace",legalEntityId:"pg-arap-entity",accountingBookId:"pg-arap-book"};
 const now="2026-12-24T10:00:00.000Z";
 const repo=new PostgresReceivablesRepository(pool,()=>now);
 let service:ReceivablesService;
 const payable="pg-arap-ap",expense="pg-arap-expense",cash="pg-arap-cash",receivable="pg-arap-ar",revenue="pg-arap-revenue";
 beforeAll(async()=>{
  const uow=await readFile(new URL("../backend/migrations/003_accounting_uow_postgres.sql",import.meta.url),"utf8");
  const docs=await readFile(new URL("../backend/migrations/004_receivables_documents_postgres.sql",import.meta.url),"utf8");
  await pool.query(uow);await pool.query(docs);
  await pool.query("DELETE FROM receivables_audit_events WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM receivables_payment_allocations WHERE receipt_id IN (SELECT receipt_id FROM receivables_receipts WHERE accounting_book_id=$1)",[scope.accountingBookId]);
  await pool.query("DELETE FROM receivables_receipts WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM receivables_document_lines WHERE document_id IN (SELECT document_id FROM receivables_documents WHERE accounting_book_id=$1)",[scope.accountingBookId]);
  await pool.query("DELETE FROM receivables_documents WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM business_parties WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_uow_audit_events WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_outbox_events WHERE aggregate_id LIKE 'pg-arap-%'");
  await pool.query("DELETE FROM accounting_posted_journals WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_command_receipts WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_approval_decisions WHERE command_id LIKE 'pg-arap-%'");
  await pool.query("DELETE FROM accounting_fiscal_periods WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_approval_policies WHERE accounting_book_id=$1",[scope.accountingBookId]);
  await pool.query("DELETE FROM accounting_currency_policies WHERE currency='ETB' AND version='pg-arap-v1'");
  await pool.query("DELETE FROM accounting_legacy_entity_book_mappings WHERE legacy_entity_id='pg-arap-legacy'");
  await pool.query("DELETE FROM accounts WHERE id IN ('pg-arap-ap','pg-arap-expense','pg-arap-cash','pg-arap-ar','pg-arap-revenue')");
  await pool.query("DELETE FROM entities WHERE id='pg-arap-legacy'");
  await pool.query("INSERT INTO entities(id,base_currency) VALUES('pg-arap-legacy','ETB')");
  await pool.query("INSERT INTO accounts(id,entity_id,currency,is_active,is_posting) VALUES('pg-arap-ap','pg-arap-legacy','ETB',1,1),('pg-arap-expense','pg-arap-legacy','ETB',1,1),('pg-arap-cash','pg-arap-legacy','ETB',1,1),('pg-arap-ar','pg-arap-legacy','ETB',1,1),('pg-arap-revenue','pg-arap-legacy','ETB',1,1)");
  await pool.query("INSERT INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES($1,$2,$3,NULL,$4,'v1',$5,'pg-verifier')",["pg-arap-legacy",scope.workspaceId,scope.legalEntityId,scope.accountingBookId,now]);
  await pool.query("INSERT INTO accounting_currency_policies(currency,version,scale,rounding_mode,effective_from) VALUES('ETB','pg-arap-v1',2,'half_up','2020-01-01')");
  await pool.query("INSERT INTO accounting_fiscal_periods(period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at) VALUES('pg-arap-period',$1,$2,NULL,$3,'2026-01-01','2026-12-31','open',1,$4)",[scope.workspaceId,scope.legalEntityId,scope.accountingBookId,now]);
  await pool.query("INSERT INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from) VALUES('pg-arap-policy','v1',$1,$2,NULL,$3,1,1,0,'2020-01-01')",[scope.workspaceId,scope.legalEntityId,scope.accountingBookId]);
  let id=0;service=new ReceivablesService(repo,{now:()=>now,id:()=> "pg-arap-event-"+(++id)});
 },30000);
 afterAll(async()=>{await pool.end();});

 async function createBill(id:string,total="7500"){
  const supplierId=id+"-supplier";
  await service.createParty({id:supplierId,scope,kind:"supplier",displayName:"PostgreSQL Supplier "+id,createdBy:"pg-maker"});
  return service.createSupplierBill({id,scope,partyId:supplierId,documentNumber:"BILL-"+id,issueDate:"2026-12-01",dueDate:"2026-12-20",effectiveDate:"2026-12-01",recordedAt:now,calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"pg-arap-v1",currencyScale:2,idempotencyKey:id+"-bill-idem",createdBy:"pg-maker",payableAccountId:payable,lines:[{id:id+"-line",description:"Equipment",netAmount:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"pg-arap-v1",scale:2,minorUnits:total},expenseAccountId:expense}]});
 }
 async function approve(commandId:string,decisionId:string){
  await pool.query("INSERT INTO accounting_approval_decisions(decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version) VALUES($1,$2,'pg-checker','approved','integration checker',$3,'v1')",[decisionId,commandId,now]);
 }
 it("persists AR invoices and customer receipts with canonical posting and settlement state",async()=>{
  await service.createParty({id:"pg-arap-customer",scope,kind:"customer",displayName:"PostgreSQL Customer",createdBy:"pg-ar-maker"});
  const invoice=await service.createInvoice({id:"pg-arap-invoice-1",scope,partyId:"pg-arap-customer",documentNumber:"AR-INV-001",issueDate:"2026-12-01",dueDate:"2026-12-31",effectiveDate:"2026-12-01",recordedAt:now,calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"pg-arap-v1",currencyScale:2,idempotencyKey:"pg-arap-invoice-idem",createdBy:"pg-ar-maker",receivableAccountId:receivable,lines:[{id:"pg-arap-invoice-line",description:"Consulting",netAmount:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"pg-arap-v1",scale:2,minorUnits:"5000"},revenueAccountId:revenue}]});
  expect((await service.issueInvoice(scope,invoice.id,"pg-ar-maker")).status).toBe("pending_approval");
  await approve(invoice.id+":posting","pg-ar-invoice-approval");
  expect((await service.resumePendingSalesDocument(scope,invoice.id,"pg-checker")).status).toBe("issued");
  const receipt=await service.receivePayment({id:"pg-arap-receipt-1",scope,partyId:"pg-arap-customer",documentNumber:"AR-RCT-001",currency:"ETB",currencyPolicyVersion:"pg-arap-v1",currencyScale:2,amountMinor:"2000",cashAccountId:cash,effectiveDate:"2026-12-10",recordedAt:now,calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"pg-arap-receipt-idem",createdBy:"pg-ar-maker",allocations:[{invoiceId:invoice.id,amountMinor:"2000"}]});
  expect(receipt.status).toBe("pending_approval");
  await approve(receipt.id+":posting","pg-ar-receipt-approval");
  expect((await service.resumePendingReceipt(scope,receipt.id,"pg-checker")).status).toBe("posted");
  expect((await pool.query("SELECT status FROM receivables_documents WHERE document_id=$1",[invoice.id])).rows[0]?.status).toBe("partially_settled");
  expect((await pool.query("SELECT status FROM receivables_payment_allocations WHERE receipt_id=$1",[receipt.id])).rows[0]?.status).toBe("posted");
  const journal=await pool.query("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key='pg-arap-receipt-idem'");
  const lines=(JSON.parse(journal.rows[0].command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(lines.find(x=>x.accountId===cash)?.functionalDebit.minorUnits).toBe("2000");
  expect(lines.find(x=>x.accountId===receivable)?.functionalCredit.minorUnits).toBe("2000");
 });
 it("persists supplier, bill, approval recovery and canonical journal in PostgreSQL",async()=>{
  const bill=await createBill("pg-arap-bill-atomic");
  expect(bill.status).toBe("draft");
  expect((await service.issueSupplierBill(scope,bill.id,"pg-maker")).status).toBe("pending_approval");
  expect((await pool.query("SELECT count(*)::text n FROM receivables_documents WHERE document_id=$1",[bill.id])).rows[0]?.n).toBe("1");
  expect((await pool.query("SELECT count(*)::text n FROM accounting_posted_journals WHERE idempotency_key=$1",[bill.id+"-bill-idem"])).rows[0]?.n).toBe("0");
  await approve(bill.id+":posting","pg-arap-bill-approval");
  expect((await service.resumePendingSalesDocument(scope,bill.id,"pg-checker")).status).toBe("issued");
  const journal=await pool.query("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key=$1",[bill.id+"-bill-idem"]);
  const lines=(JSON.parse(journal.rows[0].command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(lines.find(x=>x.accountId===expense)?.functionalDebit.minorUnits).toBe("7500");
  expect(lines.find(x=>x.accountId===payable)?.functionalCredit.minorUnits).toBe("7500");
  expect((await pool.query("SELECT count(*)::text n FROM receivables_audit_events WHERE aggregate_id=$1",[bill.id])).rows[0]?.n).toBe("3");
  expect((await pool.query("SELECT count(*)::text n FROM accounting_outbox_events WHERE aggregate_id=$1",[bill.id])).rows[0]?.n).toBe("1");
 });
 it("posts supplier payment allocation and credit note in the same PostgreSQL document store",async()=>{
  const bill=await createBill("pg-arap-bill-settlement"),supplierId=bill.id+"-supplier";
  await service.issueSupplierBill(scope,bill.id,"pg-maker");await approve(bill.id+":posting","pg-arap-payment-bill-approval");await service.resumePendingSalesDocument(scope,bill.id,"pg-checker");
  const payment=await service.paySupplier({id:"pg-arap-payment-1",scope,partyId:supplierId,documentNumber:"PAY-001",currency:"ETB",currencyPolicyVersion:"pg-arap-v1",currencyScale:2,amountMinor:"2000",cashAccountId:cash,effectiveDate:"2026-12-10",recordedAt:now,calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"pg-arap-payment-idem",createdBy:"pg-maker",allocations:[{invoiceId:bill.id,amountMinor:"2000"}]});
  expect(payment.status).toBe("pending_approval");
  await approve(payment.id+":posting","pg-arap-payment-approval");
  expect((await service.resumePendingReceipt(scope,payment.id,"pg-checker")).status).toBe("posted");
  expect((await pool.query("SELECT status FROM receivables_payment_allocations WHERE receipt_id=$1",[payment.id])).rows[0]?.status).toBe("posted");
  const credit=await service.createSupplierCreditNote({id:"pg-arap-credit-1",scope,partyId:supplierId,documentNumber:"SCN-001",issueDate:"2026-12-15",dueDate:"2026-12-15",effectiveDate:"2026-12-15",recordedAt:now,calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"pg-arap-v1",currencyScale:2,idempotencyKey:"pg-arap-credit-idem",createdBy:"pg-maker",originalBillId:bill.id,lines:[{id:"pg-arap-credit-line",originalLineId:bill.id+"-line",description:"Returned equipment",netAmount:{currency:"ETB" as CurrencyCode,currencyPolicyVersion:"pg-arap-v1",scale:2,minorUnits:"1000"},expenseAccountId:expense}]});
  expect((await service.issueSupplierCreditNote(scope,credit.id,"pg-maker")).status).toBe("pending_approval");
  await approve(credit.id+":posting","pg-arap-credit-approval");
  expect((await service.resumePendingSalesDocument(scope,credit.id,"pg-checker")).status).toBe("issued");
  const aging=await service.getPayablesAging(scope,"2026-12-24");
  const supplierDocs=aging.documents.filter(d=>d.supplierId===supplierId);
  expect(supplierDocs).toHaveLength(1);
  expect(supplierDocs[0]).toMatchObject({documentId:bill.id,paidMinor:"2000",creditedMinor:"1000",outstandingMinor:"4500",bucket:"1_30"});
  expect((await pool.query("SELECT count(*)::text n FROM receivables_payment_allocations WHERE receipt_id=$1 AND status='posted'",[payment.id])).rows[0]?.n).toBe("1");
 });
 it("rolls back journal, command receipt, audit and outbox when the document state update fails",async()=>{
  const bill=await createBill("pg-arap-bill-rollback","3000");
  await pool.query("UPDATE accounting_approval_policies SET require_maker_checker=0,minimum_approvals=0,allow_self_approval=1 WHERE policy_id='pg-arap-policy'");
  await pool.query("CREATE OR REPLACE FUNCTION pg_arap_abort_issue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='issued' THEN RAISE EXCEPTION 'injected ARAP document transition failure'; END IF; RETURN NEW; END; $$");
  await pool.query("DROP TRIGGER IF EXISTS pg_arap_abort_issue_trigger ON receivables_documents");
  await pool.query("CREATE TRIGGER pg_arap_abort_issue_trigger BEFORE UPDATE OF status ON receivables_documents FOR EACH ROW EXECUTE FUNCTION pg_arap_abort_issue()");
  await expect(service.issueSupplierBill(scope,bill.id,"pg-maker")).rejects.toThrow(/injected ARAP document transition failure/);
  expect((await pool.query("SELECT count(*)::text n FROM accounting_posted_journals WHERE idempotency_key=$1",[bill.id+"-bill-idem"])).rows[0]?.n).toBe("0");
  expect((await pool.query("SELECT count(*)::text n FROM accounting_command_receipts WHERE command_id=$1",[bill.id+":posting"])).rows[0]?.n).toBe("0");
  expect((await pool.query("SELECT count(*)::text n FROM accounting_uow_audit_events WHERE aggregate_id=$1",[bill.id])).rows[0]?.n).toBe("0");
  expect((await pool.query("SELECT count(*)::text n FROM accounting_outbox_events WHERE aggregate_id=$1",[bill.id])).rows[0]?.n).toBe("0");
  await pool.query("DROP TRIGGER pg_arap_abort_issue_trigger ON receivables_documents");
  await pool.query("DROP FUNCTION pg_arap_abort_issue()");
 });
});
