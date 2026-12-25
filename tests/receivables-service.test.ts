import { describe,expect,it } from "vitest";
import type { AccountingJournalCommand } from "../src/accounting/contracts.js";
import type { AccountingCommandPostResult } from "../src/accounting/posting-service.js";
import type { BusinessParty,PaymentAllocation,ReceivablesAuditEvent,ReceivablesDocument,ReceivablesDocumentLine,ReceivablesReceipt,ReceivablesRepository,ReceivablesUnitOfWork } from "../src/accounting/receivables-contracts.js";
import { ReceivablesService } from "../src/accounting/receivables-service.js";

const scope={workspaceId:"workspace-ar",legalEntityId:"entity-ar",accountingBookId:"book-ar"};
class MemoryRepo implements ReceivablesRepository {
 parties=new Map<string,BusinessParty>();docs=new Map<string,ReceivablesDocument>();lines=new Map<string,ReceivablesDocumentLine[]>();receipts=new Map<string,ReceivablesReceipt>();allocs:PaymentAllocation[]=[];commands:AccountingJournalCommand[]=[];audits:ReceivablesAuditEvent[]=[];pending=false;
 transaction<T>(work:(u:ReceivablesUnitOfWork)=>Promise<T>):Promise<T>{
  const u:ReceivablesUnitOfWork={
   findParty:async(_s,id)=>this.parties.get(id)??null,insertParty:async p=>{this.parties.set(p.id,p);},
   findDocument:async(_s,id)=>this.docs.get(id)??null,findDocumentByIdempotency:async(_s,key)=>[...this.docs.values()].find(d=>d.idempotencyKey===key)??null,
   insertDocument:async d=>{this.docs.set(d.id,d);},updateDocument:async(d,expected)=>{const p=this.docs.get(d.id);if(!p||p.status!==expected)return false;this.docs.set(d.id,d);return true;},
   listDocumentLines:async id=>this.lines.get(id)??[],insertDocumentLines:async ls=>{if(ls[0])this.lines.set(ls[0].documentId,[...ls]);},
   sumPostedAllocations:async id=>this.allocs.filter(a=>a.invoiceId===id&&a.status==="posted").reduce((n,a)=>n+BigInt(a.amountMinor),0n).toString(),
   sumIssuedCredits:async id=>[...this.docs.values()].filter(d=>d.kind==="credit_note"&&d.originalDocumentId===id&&d.status==="issued").reduce((n,d)=>n+BigInt(d.totalMinor),0n).toString(),
   sumIssuedCreditForLine:async _id=>"0",listDocuments:async(_s,kind)=>[...this.docs.values()].filter(d=>d.kind===kind),
   findFunctionalCurrencyPolicy:async()=>({currency:"ETB" as any,version:"etb-v1",scale:2,roundingMode:"half_even",effectiveFrom:"2026-01-01"}),assertPostingAccounts:async()=>{},
   findReceipt:async(_s,id)=>this.receipts.get(id)??null,
   findReceiptByIdempotency:async(_s,key)=>[...this.receipts.values()].find(r=>r.idempotencyKey===key)??null,
   insertReceipt:async r=>{this.receipts.set(r.id,r);},updateReceipt:async(r,expected)=>{const p=this.receipts.get(r.id);if(!p||p.status!==expected)return false;this.receipts.set(r.id,r);return true;},listReceiptAllocations:async id=>this.allocs.filter(a=>a.receiptId===id),updateAllocationsStatus:async(id,expected,next)=>{this.allocs=this.allocs.map(a=>a.receiptId===id&&a.status===expected?{...a,status:next}:a);},
   insertAllocations:async a=>{this.allocs.push(...a);},
   postAccountingCommand:async c=>{this.commands.push(c);return this.pending?{status:"pending_approval",receipt:{}} as AccountingCommandPostResult:{status:"posted",receipt:{},journal:null} as AccountingCommandPostResult;},
   appendAuditEvent:async e=>{this.audits.push(e);},enqueueOutboxEvent:async()=>{}
  };return work(u);
 }
}
const policy={currency:"ETB" as any,currencyPolicyVersion:"etb-v1",currencyScale:2};
const line=(id:string,n:string)=>({id,description:"Consulting service",netAmount:{currency:policy.currency,currencyPolicyVersion:policy.currencyPolicyVersion,scale:2,minorUnits:n},revenueAccountId:"sales-revenue"});
function setup(){let id=0;const repo=new MemoryRepo();const service=new ReceivablesService(repo,{now:()=>"2026-12-24T10:00:00Z",id:()=> "event-"+(++id)});return{repo,service};}
async function party(service:ReceivablesService){await service.createParty({id:"party-1",scope,kind:"both",displayName:"Example Trading PLC",createdBy:"maker-1"});}
function invoice(id:string,number:string,minor:string){return{id,scope,partyId:"party-1",documentNumber:number,issueDate:"2026-12-24",dueDate:"2027-01-23",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"ETHIOPIAN" as const,calendarAlgorithmVersion:"ec-jdn-beyene-kudlek-1",...policy,idempotencyKey:id+"-idem-001",createdBy:"maker-1",receivableAccountId:"trade-receivables",lines:[line("line-"+id,minor)]};}
describe("AR invoice lifecycle",()=>{
 it("keeps drafts off-ledger and issues a balanced canonical command",async()=>{const{repo,service}=setup();await party(service);const d=await service.createInvoice(invoice("invoice-1","INV-001","10000"));expect(d.status).toBe("draft");expect(repo.commands).toHaveLength(0);const issued=await service.issueInvoice(scope,d.id,"maker-1");expect(issued.status).toBe("issued");const c=repo.commands[0]!;expect(c.source.recordType).toBe("invoice");expect(c.lines.reduce((n,l)=>n+BigInt(l.functionalDebit.minorUnits),0n)).toBe(10000n);expect(c.lines.reduce((n,l)=>n+BigInt(l.functionalCredit.minorUnits),0n)).toBe(10000n);});
 it("holds maker-checker invoices pending and replays the same command after approval",async()=>{const{repo,service}=setup();await party(service);repo.pending=true;const d=await service.createInvoice(invoice("invoice-2","INV-002","5000"));expect((await service.issueInvoice(scope,d.id,"maker-1")).status).toBe("pending_approval");repo.pending=false;expect((await service.resumePendingSalesDocument(scope,d.id,"checker-1")).status).toBe("issued");expect(repo.commands[0]?.commandId).toBe(repo.commands[1]?.commandId);expect(repo.commands[1]?.actorId).toBe("maker-1");});
 it("posts partial receipts and only posted allocations reduce the invoice balance",async()=>{const{repo,service}=setup();await party(service);const d=await service.createInvoice(invoice("invoice-3","INV-003","10000"));await service.issueInvoice(scope,d.id,"maker-1");const receipt=await service.receivePayment({id:"receipt-1",scope,partyId:"party-1",documentNumber:"RCT-001",...policy,amountMinor:"4000",cashAccountId:"cash",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"receipt-idem-001",createdBy:"maker-1",allocations:[{invoiceId:d.id,amountMinor:"4000"}]});expect(receipt.status).toBe("posted");expect(repo.allocs[0]?.status).toBe("posted");expect(repo.docs.get(d.id)?.status).toBe("partially_settled");});
 it("aggregates credit-note lines and returns an idempotent replay before rechecking the cap",async()=>{
 const{service}=setup();await party(service);const inv=await service.createInvoice(invoice("invoice-credit-cap","INV-CAP","10000"));await service.issueInvoice(scope,inv.id,"maker-1");
 const base={scope,partyId:"party-1",documentNumber:"CN-CAP",issueDate:"2026-12-24",dueDate:"2026-12-24",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN" as const,calendarAlgorithmVersion:"gc-iso-1",...policy,idempotencyKey:"credit-cap-idem-01",createdBy:"maker-1",originalInvoiceId:inv.id};
 await expect(service.createCreditNote({...base,id:"credit-duplicate",lines:[{...line("credit-a","6000"),originalLineId:"line-invoice-credit-cap"},{...line("credit-b","6000"),originalLineId:"line-invoice-credit-cap"}]})).rejects.toThrow(/Cumulative credit notes/);
 const input={...base,id:"credit-replay",lines:[{...line("credit-replay-line","6000"),originalLineId:"line-invoice-credit-cap"}]};
 const created=await service.createCreditNote(input);expect((await service.issueCreditNote(scope,created.id,"maker-1")).status).toBe("issued");
 expect(await service.createCreditNote(input)).toMatchObject({id:"credit-replay",status:"issued"});
});
it("revalidates supplier-payment exposure before pending settlement recovery",async()=>{
 const{repo,service}=setup();await party(service);const bill=await service.createSupplierBill({id:"pending-bill",scope,partyId:"party-1",documentNumber:"BILL-PENDING",issueDate:"2026-12-24",dueDate:"2027-01-24",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",...policy,idempotencyKey:"pending-bill-idem",createdBy:"maker-1",payableAccountId:"trade-payables",lines:[{id:"pending-bill-line",description:"Supplies",netAmount:{currency:policy.currency,currencyPolicyVersion:policy.currencyPolicyVersion,scale:2,minorUnits:"10000"},expenseAccountId:"supplies"}]});
 await service.issueSupplierBill(scope,bill.id,"maker-1");repo.pending=true;
 const pay=(id:string)=>service.paySupplier({id,scope,partyId:"party-1",documentNumber:id,...policy,amountMinor:"6000",cashAccountId:"cash",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:id+"-idem",createdBy:"maker-1",allocations:[{invoiceId:bill.id,amountMinor:"6000"}]});
 const first=await pay("pending-payment-1"),second=await pay("pending-payment-2");expect(first.status).toBe("pending_approval");expect(second.status).toBe("pending_approval");
 repo.pending=false;expect((await service.resumePendingReceipt(scope,first.id,"checker-1")).status).toBe("posted");
 await expect(service.resumePendingReceipt(scope,second.id,"checker-2")).rejects.toThrow(/over-allocate the remaining document balance/);
});
it("rejects tax without an explicit liability account and rejects allocations beyond the receipt",async()=>{const{service}=setup();await party(service);await expect(service.createInvoice({...invoice("invoice-4","INV-004","100"),lines:[{...line("line-4","100"),taxAmount:{currency:policy.currency,currencyPolicyVersion:policy.currencyPolicyVersion,scale:2,minorUnits:"15"}}]})).rejects.toThrow(/tax-liability or recoverable-tax account/i);await expect(service.receivePayment({id:"receipt-2",scope,partyId:"party-1",documentNumber:"RCT-002",...policy,amountMinor:"100",cashAccountId:"cash",effectiveDate:"2026-12-24",recordedAt:"2026-12-24T10:00:00Z",calendarSystem:"GREGORIAN",calendarAlgorithmVersion:"gc-iso-1",idempotencyKey:"receipt-idem-002",createdBy:"maker-1",allocations:[{invoiceId:"invoice-3",amountMinor:"101"}]})).rejects.toThrow(/unapplied receipts\/payments require a separately configured/i);});
});
