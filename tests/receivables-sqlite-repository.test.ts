import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { applyMigrations,type SqliteDatabase } from "../src/storage/sqlite.js";
import type { AsyncSqliteDatabase,SqlRunResult,SqlValue } from "../src/storage/capacitor.js";
import { FinanceService } from "../src/finance/finance-service.js";
import { CapacitorSqliteReceivablesRepository } from "../src/accounting/receivables-sqlite-repository.js";
import { ReceivablesService } from "../src/accounting/receivables-service.js";
class AsyncNodeSqlite implements AsyncSqliteDatabase{
 constructor(private readonly native:DatabaseSync){}
 async execute(sql:string):Promise<void>{this.native.exec(sql);}
 async run(sql:string,values:readonly SqlValue[]=[]):Promise<SqlRunResult>{const r=this.native.prepare(sql).run(...values);return{changes:Number(r.changes)};}
 async query<T extends object>(sql:string,values:readonly SqlValue[]=[]):Promise<readonly T[]>{return this.native.prepare(sql).all(...values) as T[];}
 async transaction<T>(work:(db:AsyncSqliteDatabase)=>Promise<T>):Promise<T>{this.native.exec("BEGIN IMMEDIATE");try{const result=await work(this);this.native.exec("COMMIT");return result;}catch(e){try{this.native.exec("ROLLBACK");}catch{}throw e;}}
 async close():Promise<void>{this.native.close();}
}
const migrationIds=["001_finance_and_outbox.sql","002_outbox_leases.sql","003_finance_command_receipts.sql","004_account_lifecycle.sql","005_budgets_goals_settings.sql","006_business_vault_registry.sql","007_chart_of_accounts_hierarchy.sql","008_accounting_audit_events.sql","009_legacy_entity_book_mapping.sql","010_accounting_uow_and_posting_guards.sql","011_finance_reversal_commands.sql","012_receivables_documents.sql","013_payables_supplier_bills.sql","014_payables_supplier_payments.sql"];
const scope={workspaceId:"workspace:business",legalEntityId:"legal:business",accountingBookId:"book:business"};
describe("Capacitor SQLite AR repository and canonical posting transaction",()=>{
 let native:DatabaseSync;let db:AsyncNodeSqlite;let service:ReceivablesService;let ar:string;let revenue:string;let cash:string;let expense:string;let payable:string;
 beforeEach(async()=>{
  native=new DatabaseSync(":memory:");
  const migrations=await Promise.all(migrationIds.map(async id=>({id,sql:await readFile(new URL("../migrations/"+id,import.meta.url),"utf8")})));
  applyMigrations(native as unknown as SqliteDatabase,migrations);db=new AsyncNodeSqlite(native);
  const finance=new FinanceService(db);await finance.initialize(["business"]);
  native.prepare("INSERT INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?,?)").run("business",scope.workspaceId,scope.legalEntityId,null,scope.accountingBookId,"ar-test-v1","2026-01-01T00:00:00Z","owner-1");
  native.prepare("INSERT INTO accounting_currency_policies(currency,version,scale,rounding_mode,effective_from,effective_to) VALUES(?,?,?,?,?,NULL)").run("ETB","etb-v1",2,"half_even","2026-01-01");
  native.prepare("INSERT INTO accounting_fiscal_periods(period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run("ar-period",scope.workspaceId,scope.legalEntityId,null,scope.accountingBookId,"2026-01-01","2026-12-31","open",1,"2026-01-01T00:00:00Z");
  native.prepare("INSERT INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to) VALUES(?,?,?,?,?,?,?,?,?,?,NULL)").run("ar-policy","v1",scope.workspaceId,scope.legalEntityId,null,scope.accountingBookId,1,1,0,"2026-01-01");
  ar=(native.prepare("SELECT id FROM accounts WHERE entity_id='business' AND code='1100'").get() as {id:string}).id;
  revenue=(native.prepare("SELECT id FROM accounts WHERE entity_id='business' AND code='4000'").get() as {id:string}).id;
  cash=(native.prepare("SELECT id FROM accounts WHERE entity_id='business' AND code='1000'").get() as {id:string}).id;
  expense=(native.prepare("SELECT id FROM accounts WHERE entity_id='business' AND code='5000'").get() as {id:string}).id;
  payable=(native.prepare("SELECT id FROM accounts WHERE entity_id='business' AND code='2000'").get() as {id:string}).id;
  let n=0;service=new ReceivablesService(new CapacitorSqliteReceivablesRepository(db,()=>"2026-12-24T10:00:00Z"),{now:()=>"2026-12-24T10:00:00Z",id:()=> "ar-event-"+(++n)});
 });
 afterEach(async()=>{await db.close();});
 async function makeInvoice(id="ar-invoice-1"){
  await service.createParty({id:"ar-customer-1",scope,kind:"customer",displayName:"Example Customer",createdBy:"maker-1"});
  return service.createInvoice({id,scope,partyId:"ar-customer-1",documentNumber:"INV-"+id,issueDate:"2026-12-24",dueDate:"2027-01-23",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"ETHIOPIAN",calendarAlgorithmVersion:"ec-jdn-beyene-kudlek-1",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,idempotencyKey:id+"-idem-001",createdBy:"maker-1",receivableAccountId:ar,lines:[{id:id+"-line-1",description:"Services",netAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"10000"},revenueAccountId:revenue}]});
 }
 function approve(commandId:string,checker:string){native.prepare("INSERT INTO accounting_approval_decisions(decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version) VALUES(?,?,?,?,?,?,?)").run("decision-"+commandId,commandId,checker,"approved","Independent review","2026-12-24T10:01:00Z","v1");}
 it("persists invoice and receipt atomically with canonical posting and checker recovery",async()=>{
  const draft=await makeInvoice();expect(draft.status).toBe("draft");
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:0});
  expect((await service.issueInvoice(scope,draft.id,"maker-1")).status).toBe("pending_approval");
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:0});
  approve(draft.id+":posting","checker-1");
  expect((await service.resumePendingSalesDocument(scope,draft.id,"checker-1")).status).toBe("issued");
  expect((await service.issueInvoice(scope,draft.id,"maker-1")).status).toBe("issued");
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:1});
  const receipt=await service.receivePayment({id:"ar-receipt-1",scope,partyId:"ar-customer-1",documentNumber:"RCT-001",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,amountMinor:"4000",cashAccountId:cash,effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:02:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"ar-receipt-idem-001",createdBy:"maker-1",allocations:[{invoiceId:draft.id,amountMinor:"4000"}]});
  expect(receipt.status).toBe("pending_approval");
  expect(native.prepare("SELECT status FROM receivables_payment_allocations WHERE receipt_id=?").get(receipt.id)).toMatchObject({status:"pending"});
  approve(receipt.id+":posting","checker-2");
  expect((await service.resumePendingReceipt(scope,receipt.id,"checker-2")).status).toBe("posted");
  expect((await service.resumePendingReceipt(scope,receipt.id,"checker-2")).status).toBe("posted");
  expect(native.prepare("SELECT status FROM receivables_payment_allocations WHERE receipt_id=?").get(receipt.id)).toMatchObject({status:"posted"});
  expect(native.prepare("SELECT status FROM receivables_documents WHERE document_id=?").get(draft.id)).toMatchObject({status:"partially_settled"});
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:2});
 });
 it("creates and posts supplier bills through the shared document and canonical posting UoW",async()=>{
  await service.createParty({id:"ap-supplier-1",scope,kind:"supplier",displayName:"Example Supplier",createdBy:"ap-maker"});
  const bill=await service.createSupplierBill({id:"ap-bill-1",scope,partyId:"ap-supplier-1",documentNumber:"BILL-001",issueDate:"2026-12-24",dueDate:"2027-01-23",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,idempotencyKey:"ap-bill-idem-001",createdBy:"ap-maker",payableAccountId:payable,lines:[{id:"ap-bill-line-1",description:"Office supplies",netAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"7500"},expenseAccountId:expense}]});
  expect(bill.kind).toBe("supplier_bill");expect(bill.status).toBe("draft");
  expect((await service.issueSupplierBill(scope,bill.id,"ap-maker")).status).toBe("pending_approval");
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:0});
  approve(bill.id+":posting","ap-checker");
  expect((await service.resumePendingSalesDocument(scope,bill.id,"ap-checker")).status).toBe("issued");
  const stored=native.prepare("SELECT payable_account_id,status FROM receivables_documents WHERE document_id=?").get(bill.id) as {payable_account_id:string;status:string};
  expect(stored).toMatchObject({payable_account_id:payable,status:"issued"});
  const journal=native.prepare("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key=?").get("ap-bill-idem-001") as {command_json:string};
  const lines=(JSON.parse(journal.command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(lines.find(l=>l.accountId===expense)?.functionalDebit.minorUnits).toBe("7500");
  expect(lines.find(l=>l.accountId===payable)?.functionalCredit.minorUnits).toBe("7500");
  expect((await service.issueSupplierBill(scope,bill.id,"ap-maker")).status).toBe("issued");
  const payment=await service.paySupplier({id:"ap-payment-1",scope,partyId:"ap-supplier-1",documentNumber:"PAY-001",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,amountMinor:"2500",cashAccountId:cash,effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:02:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"ap-payment-idem-001",createdBy:"ap-maker",allocations:[{invoiceId:bill.id,amountMinor:"2500"}]});
  expect(payment.status).toBe("pending_approval");
  expect(native.prepare("SELECT status FROM receivables_payment_allocations WHERE receipt_id=?").get(payment.id)).toMatchObject({status:"pending"});
  approve(payment.id+":posting","ap-payment-checker");
  expect((await service.resumePendingReceipt(scope,payment.id,"ap-payment-checker")).status).toBe("posted");
  expect(native.prepare("SELECT status FROM receivables_payment_allocations WHERE receipt_id=?").get(payment.id)).toMatchObject({status:"posted"});
  expect(native.prepare("SELECT status FROM receivables_documents WHERE document_id=?").get(bill.id)).toMatchObject({status:"partially_settled"});
  const paymentJournal=native.prepare("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key=?").get("ap-payment-idem-001") as {command_json:string};
  const paymentLines=(JSON.parse(paymentJournal.command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(paymentLines.find(l=>l.accountId===payable)?.functionalDebit.minorUnits).toBe("2500");
  expect(paymentLines.find(l=>l.accountId===cash)?.functionalCredit.minorUnits).toBe("2500");
 });
 it("posts credit notes as balanced reversals and reduces the original invoice exposure",async()=>{
  const draft=await makeInvoice("ar-credit-invoice");
  expect((await service.issueInvoice(scope,draft.id,"maker-1")).status).toBe("pending_approval");
  approve(draft.id+":posting","checker-credit-invoice");
  expect((await service.resumePendingSalesDocument(scope,draft.id,"checker-credit-invoice")).status).toBe("issued");
  const credit=await service.createCreditNote({id:"ar-credit-note-1",scope,partyId:"ar-customer-1",documentNumber:"CN-001",issueDate:"2026-12-24",dueDate:"2026-12-24",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:03:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,idempotencyKey:"ar-credit-note-idem-1",createdBy:"maker-1",originalInvoiceId:draft.id,lines:[{id:"ar-credit-line-1",originalLineId:"ar-credit-invoice-line-1",description:"Service credit",netAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"2500"},revenueAccountId:revenue}]});
  expect(credit.status).toBe("draft");
  expect((await service.issueCreditNote(scope,credit.id,"maker-1")).status).toBe("pending_approval");
  approve(credit.id+":posting","checker-credit-note");
  expect((await service.resumePendingSalesDocument(scope,credit.id,"checker-credit-note")).status).toBe("issued");
  expect(native.prepare("SELECT status FROM receivables_documents WHERE document_id=?").get(draft.id)).toMatchObject({status:"partially_settled"});
  const journal=native.prepare("SELECT command_json FROM accounting_posted_journals ORDER BY rowid DESC LIMIT 1").get() as {command_json:string};
  const lines=(JSON.parse(journal.command_json) as {lines:{functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(lines.reduce((n,l)=>n+BigInt(l.functionalDebit.minorUnits),0n)).toBe(2500n);
  expect(lines.reduce((n,l)=>n+BigInt(l.functionalCredit.minorUnits),0n)).toBe(2500n);
 });
 it("posts recoverable supplier tax, supplier credit notes and date-correct AP aging",async()=>{
  await service.createParty({id:"ap-aging-supplier",scope,kind:"supplier",displayName:"Aging Supplier PLC",createdBy:"ap-maker"});
  const bill=await service.createSupplierBill({id:"ap-aging-bill",scope,partyId:"ap-aging-supplier",documentNumber:"BILL-AGING",issueDate:"2026-11-01",dueDate:"2026-11-20",effectiveDate:"2026-11-01",recordedAt:"2026-11-01T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,idempotencyKey:"ap-aging-bill-idem",createdBy:"ap-maker",payableAccountId:payable,lines:[{id:"ap-aging-line",description:"Equipment",netAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"7500"},taxAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1500"},recoverableTaxAccountId:cash,expenseAccountId:expense}]});
  expect(bill.totalMinor).toBe("9000");expect((await service.issueSupplierBill(scope,bill.id,"ap-maker")).status).toBe("pending_approval");approve(bill.id+":posting","ap-bill-checker");expect((await service.resumePendingSalesDocument(scope,bill.id,"ap-bill-checker")).status).toBe("issued");
  const billJournal=native.prepare("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key=?").get("ap-aging-bill-idem") as {command_json:string};
  const billLines=(JSON.parse(billJournal.command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(billLines.find(l=>l.accountId===cash)?.functionalDebit.minorUnits).toBe("1500");expect(billLines.find(l=>l.accountId===payable)?.functionalCredit.minorUnits).toBe("9000");
  const payment=await service.paySupplier({id:"ap-aging-payment",scope,partyId:"ap-aging-supplier",documentNumber:"PAY-AGING",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,amountMinor:"2000",cashAccountId:cash,effectiveDate:"2026-12-10",recordedAt:"2026-12-10T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"ap-aging-payment-idem",createdBy:"ap-maker",allocations:[{invoiceId:bill.id,amountMinor:"2000"}]});
  approve(payment.id+":posting","ap-payment-checker");expect((await service.resumePendingReceipt(scope,payment.id,"ap-payment-checker")).status).toBe("posted");
  const credit=await service.createSupplierCreditNote({id:"ap-aging-credit",scope,partyId:"ap-aging-supplier",documentNumber:"SCN-AGING",issueDate:"2026-12-15",dueDate:"2026-12-15",effectiveDate:"2026-12-15",recordedAt:"2026-12-15T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",currency:"ETB",currencyPolicyVersion:"etb-v1",currencyScale:2,idempotencyKey:"ap-aging-credit-idem",createdBy:"ap-maker",originalBillId:bill.id,lines:[{id:"ap-aging-credit-line",originalLineId:"ap-aging-line",description:"Returned equipment",netAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"1000"},taxAmount:{currency:"ETB" as any,currencyPolicyVersion:"etb-v1",scale:2,minorUnits:"200"},recoverableTaxAccountId:cash,expenseAccountId:expense}]});
  expect(credit.totalMinor).toBe("1200");expect((await service.issueSupplierCreditNote(scope,credit.id,"ap-maker")).status).toBe("pending_approval");approve(credit.id+":posting","ap-credit-checker");expect((await service.resumePendingSalesDocument(scope,credit.id,"ap-credit-checker")).status).toBe("issued");
  const report=await service.getPayablesAging(scope,"2026-12-24");expect(report.documents).toHaveLength(1);expect(report.documents[0]).toMatchObject({documentId:bill.id,paidMinor:"2000",creditedMinor:"1200",outstandingMinor:"5800",daysPastDue:34,bucket:"31_60"});expect(report.suppliers[0]?.days31To60Minor).toBe("5800");expect(report.totalsByCurrency[0]?.outstandingMinor).toBe("5800");
  const creditJournal=native.prepare("SELECT command_json FROM accounting_posted_journals WHERE idempotency_key=?").get("ap-aging-credit-idem") as {command_json:string};
  const creditLines=(JSON.parse(creditJournal.command_json) as {lines:{accountId:string;functionalDebit:{minorUnits:string};functionalCredit:{minorUnits:string}}[]}).lines;
  expect(creditLines.find(l=>l.accountId===payable)?.functionalDebit.minorUnits).toBe("1200");expect(creditLines.find(l=>l.accountId===expense)?.functionalCredit.minorUnits).toBe("1000");expect(creditLines.find(l=>l.accountId===cash)?.functionalCredit.minorUnits).toBe("200");
  const prior=await service.getPayablesAging(scope,"2026-12-12");expect(prior.documents[0]?.outstandingMinor).toBe("7000");
 });
 it("rolls back canonical journal, receipt, audit and outbox if the AR document transition fails",async()=>{
  const draft=await makeInvoice("ar-rollback-invoice");
  native.prepare("UPDATE accounting_approval_policies SET require_maker_checker=0,minimum_approvals=0,allow_self_approval=1 WHERE policy_id='ar-policy'").run();
  native.exec("CREATE TRIGGER stop_ar_issue BEFORE UPDATE OF status ON receivables_documents WHEN NEW.status='issued' BEGIN SELECT RAISE(ABORT,'injected AR transition failure'); END");
  await expect(service.issueInvoice(scope,draft.id,"maker-1")).rejects.toThrow(/injected AR transition failure/);
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_posted_journals").get()).toMatchObject({n:0});
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_command_receipts").get()).toMatchObject({n:0});
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_uow_audit_events").get()).toMatchObject({n:0});
  expect(native.prepare("SELECT COUNT(*) AS n FROM accounting_outbox_events").get()).toMatchObject({n:0});
 });
});
