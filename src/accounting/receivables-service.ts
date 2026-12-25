import type { AccountingJournalCommand, AccountingScope, CurrencyAmount } from "./contracts.js";
import type { AccountingCommandPostResult } from "./posting-service.js";
import { documentLineTotal, validateDocumentDates, validateDocumentLine, validateParty, type BusinessParty, type PaymentAllocation, type PayablesAgingReport, type PayablesAgingDocument, type PayablesAgingSupplier, type ReceivablesDocument, type ReceivablesDocumentLine, type ReceivablesReceipt, type ReceivablesRepository, type ReceivablesUnitOfWork } from "./receivables-contracts.js";

export interface CreatePartyInput extends Omit<BusinessParty,"createdAt"|"status">{readonly status?:"active"|"inactive";}
export interface CreateInvoiceInput {
  readonly id:string;readonly scope:AccountingScope;readonly partyId:string;readonly documentNumber:string;
  readonly issueDate:string;readonly dueDate:string;readonly effectiveDate:string;readonly recordedAt:string;
  readonly calendarSystem:"ETHIOPIAN"|"GREGORIAN";readonly calendarAlgorithmVersion:string;
  readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;
  readonly idempotencyKey:string;readonly createdBy:string;readonly receivableAccountId:string;
  readonly lines:readonly Omit<ReceivablesDocumentLine,"documentId">[];readonly memo?:string;
}
export interface CreateCreditNoteInput extends Omit<CreateInvoiceInput,"receivableAccountId">{readonly originalInvoiceId:string;}
export interface CreateSupplierBillInput extends Omit<CreateInvoiceInput,"receivableAccountId"|"lines">{readonly payableAccountId:string;readonly lines:readonly (Omit<ReceivablesDocumentLine,"documentId"|"revenueAccountId"> & {readonly expenseAccountId:string})[];}
export interface CreateSupplierCreditNoteInput extends Omit<CreateSupplierBillInput,"payableAccountId">{readonly originalBillId:string;}
export interface ReceivePaymentInput {
  readonly id:string;readonly scope:AccountingScope;readonly partyId:string;readonly documentNumber:string;
  readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;
  readonly amountMinor:string;readonly cashAccountId:string;readonly effectiveDate:string;readonly recordedAt:string;
  readonly calendarSystem:"ETHIOPIAN"|"GREGORIAN";readonly calendarAlgorithmVersion:string;
  readonly idempotencyKey:string;readonly createdBy:string;
  readonly allocations:readonly {readonly invoiceId:string;readonly amountMinor:string}[];
}
export type PaySupplierInput=ReceivePaymentInput;
export interface ReceivablesServiceOptions{readonly now?:()=>string;readonly id?:()=>string;}
const safeKey=(v:string)=>{const k=v.trim();if(!/^[A-Za-z0-9:_-]{8,128}$/.test(k))throw new Error("A stable 8–128 character idempotency key is required.");return k;};
const safeId=(v:string,l:string)=>{if(!/^[A-Za-z0-9:_-]{2,128}$/.test(v))throw new Error(l+" is invalid.");};
const positive=(v:string,l:string)=>{if(!/^[1-9][0-9]*$/.test(v))throw new Error(l+" must be a positive integer minor-unit amount.");};
const sum=(xs:readonly bigint[])=>xs.reduce((a,b)=>a+b,0n);
const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const same=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const documentIdentity=(d:ReceivablesDocument)=>({id:d.id,scope:d.scope,kind:d.kind,partyId:d.partyId,documentNumber:d.documentNumber,issueDate:d.issueDate,dueDate:d.dueDate,effectiveDate:d.effectiveDate,recordedAt:d.recordedAt,calendarSystem:d.calendarSystem,calendarAlgorithmVersion:d.calendarAlgorithmVersion,currency:d.currency,currencyPolicyVersion:d.currencyPolicyVersion,currencyScale:d.currencyScale,totalMinor:d.totalMinor,idempotencyKey:d.idempotencyKey,createdBy:d.createdBy,receivableAccountId:d.receivableAccountId??null,payableAccountId:d.payableAccountId??null,originalDocumentId:d.originalDocumentId??null,memo:d.memo??null});
const amt=(c:string,p:string,s:number,n:bigint):CurrencyAmount=>({currency:c as CurrencyAmount["currency"],currencyPolicyVersion:p,scale:s,minorUnits:n.toString()});
const jline=(accountId:string,c:string,p:string,s:number,side:"debit"|"credit",n:bigint)=>({accountId,transactionDebit:amt(c,p,s,side==="debit"?n:0n),transactionCredit:amt(c,p,s,side==="credit"?n:0n),functionalDebit:amt(c,p,s,side==="debit"?n:0n),functionalCredit:amt(c,p,s,side==="credit"?n:0n),dimensions:{module:"accounts-receivable"}});
function invoiceCommand(d:ReceivablesDocument,ls:readonly ReceivablesDocumentLine[],actorId:string):AccountingJournalCommand{
 const credit=d.kind==="credit_note",lines=[jline(d.receivableAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,credit?"credit":"debit",BigInt(d.totalMinor))];
 for(const l of ls){lines.push(jline(l.revenueAccountId,d.currency,d.currencyPolicyVersion,d.currencyScale,credit?"debit":"credit",BigInt(l.netAmount.minorUnits)));if(l.taxAmount&&l.taxLiabilityAccountId)lines.push(jline(l.taxLiabilityAccountId,d.currency,d.currencyPolicyVersion,d.currencyScale,credit?"debit":"credit",BigInt(l.taxAmount.minorUnits)));}
 return{schemaVersion:1,commandId:d.id+":posting",idempotencyKey:d.idempotencyKey,scope:d.scope,effectiveDate:d.effectiveDate,recordedAt:d.recordedAt,calendarInput:{system:d.calendarSystem,algorithmVersion:d.calendarAlgorithmVersion},source:{module:"accounts_receivable",recordType:credit?"credit_note":"invoice",recordId:d.id,documentId:d.id},actorId,lines};
}
function supplierBillCommand(d:ReceivablesDocument,ls:readonly ReceivablesDocumentLine[],actorId:string):AccountingJournalCommand{
 const lines=[jline(d.payableAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,"credit",BigInt(d.totalMinor))];
 for(const l of ls){lines.push(jline(l.expenseAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,"debit",BigInt(l.netAmount.minorUnits)));if(l.taxAmount)lines.push(jline(l.recoverableTaxAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,"debit",BigInt(l.taxAmount.minorUnits)));}
 return{schemaVersion:1,commandId:d.id+":posting",idempotencyKey:d.idempotencyKey,scope:d.scope,effectiveDate:d.effectiveDate,recordedAt:d.recordedAt,calendarInput:{system:d.calendarSystem,algorithmVersion:d.calendarAlgorithmVersion},source:{module:"accounts_payable",recordType:"supplier_bill",recordId:d.id,documentId:d.id},actorId,lines};
}
function supplierCreditNoteCommand(d:ReceivablesDocument,ls:readonly ReceivablesDocumentLine[],actorId:string):AccountingJournalCommand{
 const lines=[jline(d.payableAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,"debit",BigInt(d.totalMinor))];
 for(const l of ls){lines.push(jline(l.expenseAccountId??l.revenueAccountId,d.currency,d.currencyPolicyVersion,d.currencyScale,"credit",BigInt(l.netAmount.minorUnits)));if(l.taxAmount)lines.push(jline(l.recoverableTaxAccountId!,d.currency,d.currencyPolicyVersion,d.currencyScale,"credit",BigInt(l.taxAmount.minorUnits)));}
 return{schemaVersion:1,commandId:d.id+":posting",idempotencyKey:d.idempotencyKey,scope:d.scope,effectiveDate:d.effectiveDate,recordedAt:d.recordedAt,calendarInput:{system:d.calendarSystem,algorithmVersion:d.calendarAlgorithmVersion},source:{module:"accounts_payable",recordType:"supplier_credit_note",recordId:d.id,documentId:d.id},actorId,lines};
}
function receiptCommand(r:ReceivablesReceipt,allocs:readonly PaymentAllocation[],documents:readonly ReceivablesDocument[],actor:string):AccountingJournalCommand{
 const direction=r.direction??"customer_receipt",total=sum(allocs.map(a=>BigInt(a.amountMinor)));
 const lines=[jline(r.cashAccountId,r.currency,r.currencyPolicyVersion,r.currencyScale,direction==="supplier_payment"?"credit":"debit",total)];
 for(const document of documents){const amount=sum(allocs.filter(a=>a.invoiceId===document.id).map(a=>BigInt(a.amountMinor)));const account=direction==="supplier_payment"?document.payableAccountId!:document.receivableAccountId!;lines.push(jline(account,r.currency,r.currencyPolicyVersion,r.currencyScale,direction==="supplier_payment"?"debit":"credit",amount));}
 return{schemaVersion:1,commandId:r.id+":posting",idempotencyKey:r.idempotencyKey,scope:r.scope,effectiveDate:r.effectiveDate,recordedAt:r.recordedAt,calendarInput:{system:r.calendarSystem,algorithmVersion:r.calendarAlgorithmVersion},source:{module:direction==="supplier_payment"?"accounts_payable":"accounts_receivable",recordType:direction,recordId:r.id},actorId:actor,lines};
}
async function assertDocumentPostingReady(u:ReceivablesUnitOfWork,d:ReceivablesDocument,lines:readonly ReceivablesDocumentLine[]):Promise<void>{
 const functional=await u.findFunctionalCurrencyPolicy(d.scope,d.effectiveDate);
 if(!functional||functional.currency!==d.currency||functional.version!==d.currencyPolicyVersion||functional.scale!==d.currencyScale)
  throw new Error("AR posting requires an effective matching functional-currency policy; cross-currency posting is disabled until explicit FX snapshots are implemented.");
 const isPayable=d.kind==="supplier_bill"||(d.kind==="credit_note"&&Boolean(d.payableAccountId));
 for(const line of lines)if(line.taxAmount&&(isPayable?!line.recoverableTaxAccountId||Boolean(line.taxLiabilityAccountId):!line.taxLiabilityAccountId||Boolean(line.recoverableTaxAccountId)))throw new Error("Tax account type must match the document's payable or receivable direction.");
 const control=isPayable?d.payableAccountId:d.receivableAccountId;
 await u.assertPostingAccounts(d.scope,[control!,...lines.flatMap(l=>[isPayable?(l.expenseAccountId??l.revenueAccountId):l.revenueAccountId,...(isPayable?(l.recoverableTaxAccountId?[l.recoverableTaxAccountId]:[]):(l.taxLiabilityAccountId?[l.taxLiabilityAccountId]:[]))])],d.currency);
}
export class ReceivablesService{
 private readonly now:()=>string;private readonly id:()=>string;
 constructor(private readonly repo:ReceivablesRepository,o:ReceivablesServiceOptions={}){this.now=o.now??(()=>new Date().toISOString());this.id=o.id??(()=>globalThis.crypto.randomUUID());}
 async createParty(i:CreatePartyInput):Promise<BusinessParty>{
  const p:BusinessParty={...i,status:i.status??"active",createdAt:this.now()};validateParty(p);
  await this.repo.transaction(async u=>{await u.insertParty(p);await u.appendAuditEvent({id:this.id(),scope:p.scope,aggregateType:"party",aggregateId:p.id,eventType:"party.created",actorId:p.createdBy,occurredAt:p.createdAt,metadata:{kind:p.kind}});});return p;
 }
 async createInvoice(i:CreateInvoiceInput):Promise<ReceivablesDocument>{
  const d=this.makeDoc(i,"invoice",sumLines(i).toString());const ls=i.lines.map(l=>({...l,documentId:i.id}));
  return this.repo.transaction(async u=>{const p=await u.findParty(i.scope,i.partyId);if(!p||p.status!=="active"||!(p.kind==="customer"||p.kind==="both"))throw new Error("An active customer party is required.");
   const old=await u.findDocumentByIdempotency(i.scope,d.idempotencyKey);if(old){const priorLines=[...(await u.listDocumentLines(old.id))].sort((a,b)=>a.id.localeCompare(b.id));const expectedLines=[...ls].sort((a,b)=>a.id.localeCompare(b.id));if(!same(documentIdentity(old),documentIdentity(d))||!same(priorLines,expectedLines))throw new Error("Invoice idempotency key conflicts with different document content.");return old;}
   await u.insertDocument(d);await u.insertDocumentLines(ls);await u.appendAuditEvent({id:this.id(),scope:d.scope,aggregateType:"document",aggregateId:d.id,eventType:"invoice.draft_created",actorId:d.createdBy,occurredAt:d.recordedAt,metadata:{totalMinor:d.totalMinor,currency:d.currency}});return d;});
 }
 async createSupplierBill(i:CreateSupplierBillInput):Promise<ReceivablesDocument>{
  const key=safeKey(i.idempotencyKey);safeId(i.id,"Supplier bill ID");safeId(i.partyId,"Supplier ID");validateDocumentDates(i.issueDate,i.dueDate,i.effectiveDate);
  if(!i.lines.length)throw new Error("A supplier bill requires at least one line.");
  const lines:ReceivablesDocumentLine[]=i.lines.map(l=>{const line={...l,documentId:i.id,revenueAccountId:l.expenseAccountId};validateDocumentLine(line,i.currency,i.currencyPolicyVersion,i.currencyScale);return line;});
  const total=sum(lines.map(documentLineTotal));if(total<=0n)throw new Error("Supplier bill total must be positive.");
  if(!i.payableAccountId.trim())throw new Error("Accounts-payable control account is required.");
  const d:ReceivablesDocument={id:i.id,scope:i.scope,kind:"supplier_bill",partyId:i.partyId,documentNumber:i.documentNumber,status:"draft",issueDate:i.issueDate,dueDate:i.dueDate,effectiveDate:i.effectiveDate,recordedAt:i.recordedAt,calendarSystem:i.calendarSystem,calendarAlgorithmVersion:i.calendarAlgorithmVersion,currency:i.currency,currencyPolicyVersion:i.currencyPolicyVersion,currencyScale:i.currencyScale,totalMinor:total.toString(),idempotencyKey:key,createdBy:i.createdBy,payableAccountId:i.payableAccountId,...(i.memo?{memo:i.memo}:{})};
  return this.repo.transaction(async u=>{const p=await u.findParty(i.scope,i.partyId);if(!p||p.status!=="active"||!(p.kind==="supplier"||p.kind==="both"))throw new Error("An active supplier party is required.");
   const old=await u.findDocumentByIdempotency(i.scope,key);if(old){const prior=[...(await u.listDocumentLines(old.id))].sort((a,b)=>a.id.localeCompare(b.id));const expected=[...lines].sort((a,b)=>a.id.localeCompare(b.id));if(!same(documentIdentity(old),documentIdentity(d))||!same(prior,expected))throw new Error("Supplier-bill idempotency key conflicts with different document content.");return old;}
   await u.insertDocument(d);await u.insertDocumentLines(lines);await u.appendAuditEvent({id:this.id(),scope:d.scope,aggregateType:"document",aggregateId:d.id,eventType:"supplier_bill.draft_created",actorId:d.createdBy,occurredAt:d.recordedAt,metadata:{totalMinor:d.totalMinor,currency:d.currency}});return d;});
 }
 async issueSupplierBill(s:AccountingScope,id:string,actor:string){return this.issueSalesDocument(s,id,actor,"supplier_bill");}
 async createSupplierCreditNote(i:CreateSupplierCreditNoteInput):Promise<ReceivablesDocument>{
  const key=safeKey(i.idempotencyKey);safeId(i.id,"Supplier credit note ID");safeId(i.partyId,"Supplier ID");validateDocumentDates(i.issueDate,i.dueDate,i.effectiveDate);
  if(!i.lines.length)throw new Error("A supplier credit note requires at least one line.");
  const lines:ReceivablesDocumentLine[]=i.lines.map(l=>{const line={...l,documentId:i.id,revenueAccountId:l.expenseAccountId};validateDocumentLine(line,i.currency,i.currencyPolicyVersion,i.currencyScale);return line;});
  const total=sum(lines.map(documentLineTotal));if(total<=0n)throw new Error("Supplier credit note total must be positive.");
  return this.repo.transaction(async u=>{const original=await u.findDocument(i.scope,i.originalBillId);if(!original||original.kind!=="supplier_bill"||!["issued","partially_settled","settled"].includes(original.status))throw new Error("Supplier credit note requires an issued supplier bill.");
   if(original.partyId!==i.partyId||original.currency!==i.currency||original.currencyPolicyVersion!==i.currencyPolicyVersion||original.currencyScale!==i.currencyScale)throw new Error("Supplier credit note party and currency precision must match the original bill.");
   const d:ReceivablesDocument={id:i.id,scope:i.scope,kind:"credit_note",partyId:i.partyId,documentNumber:i.documentNumber,status:"draft",issueDate:i.issueDate,dueDate:i.dueDate,effectiveDate:i.effectiveDate,recordedAt:i.recordedAt,calendarSystem:i.calendarSystem,calendarAlgorithmVersion:i.calendarAlgorithmVersion,currency:i.currency,currencyPolicyVersion:i.currencyPolicyVersion,currencyScale:i.currencyScale,totalMinor:total.toString(),idempotencyKey:key,createdBy:i.createdBy,...(original.payableAccountId?{payableAccountId:original.payableAccountId}:{}),originalDocumentId:original.id,...(i.memo?{memo:i.memo}:{})};
   const prior=await u.findDocumentByIdempotency(i.scope,key);if(prior){const priorLines=[...(await u.listDocumentLines(prior.id))].sort((a,b)=>a.id.localeCompare(b.id)),expected=[...lines].sort((a,b)=>a.id.localeCompare(b.id));if(!same(documentIdentity(prior),documentIdentity(d))||!same(priorLines,expected))throw new Error("Supplier credit-note idempotency key conflicts with different document content.");return prior;}
   const originals=await u.listDocumentLines(original.id),byId=new Map(originals.map(l=>[l.id,l])),proposed=new Map<string,bigint>();
   for(const l of lines){const source=byId.get(l.originalLineId??"");if(!source||source.expenseAccountId!==l.expenseAccountId||(l.taxAmount&&source.recoverableTaxAccountId!==l.recoverableTaxAccountId))throw new Error("Supplier credit note lines must reference original expense and recoverable-tax accounts.");proposed.set(source.id,(proposed.get(source.id)??0n)+documentLineTotal(l));}
   for(const [lineId,amount] of proposed){const source=byId.get(lineId)!;if(BigInt(await u.sumIssuedCreditForLine(lineId))+amount>documentLineTotal(source))throw new Error("Supplier credit notes cannot exceed the original bill line.");}
   await u.insertDocument(d);await u.insertDocumentLines(lines);await u.appendAuditEvent({id:this.id(),scope:d.scope,aggregateType:"document",aggregateId:d.id,eventType:"supplier_credit_note.draft_created",actorId:d.createdBy,occurredAt:d.recordedAt,metadata:{originalBillId:original.id,totalMinor:d.totalMinor}});return d;});
 }
 async issueSupplierCreditNote(s:AccountingScope,id:string,actor:string){return this.issueSalesDocument(s,id,actor,"credit_note");}
 async createCreditNote(i:CreateCreditNoteInput):Promise<ReceivablesDocument>{
  const key=safeKey(i.idempotencyKey);safeId(i.id,"Credit note ID");validateDocumentDates(i.issueDate,i.dueDate,i.effectiveDate);
  const lines=i.lines.map(l=>({...l,documentId:i.id}));for(const l of lines)validateDocumentLine(l,i.currency,i.currencyPolicyVersion,i.currencyScale);
  const total=sum(lines.map(documentLineTotal));if(total<=0n)throw new Error("Credit note total must be positive.");
  return this.repo.transaction(async u=>{const original=await u.findDocument(i.scope,i.originalInvoiceId);if(!original||original.kind!=="invoice"||!["issued","partially_settled","settled"].includes(original.status))throw new Error("Credit note requires an issued invoice in this accounting scope.");
   if(original.partyId!==i.partyId||original.currency!==i.currency||original.currencyPolicyVersion!==i.currencyPolicyVersion)throw new Error("Credit note party and currency policy must match the original invoice.");
   const d=this.makeDoc(i,"credit_note",total.toString(),original.id,original.receivableAccountId);
   const prior=await u.findDocumentByIdempotency(i.scope,d.idempotencyKey);if(prior){const priorLines=[...(await u.listDocumentLines(prior.id))].sort((a,b)=>a.id.localeCompare(b.id));const expectedLines=[...lines].sort((a,b)=>a.id.localeCompare(b.id));if(!same(documentIdentity(prior),documentIdentity(d))||!same(priorLines,expectedLines))throw new Error("Credit-note idempotency key conflicts with different document content.");return prior;}
   const originals=await u.listDocumentLines(original.id),byId=new Map(originals.map(l=>[l.id,l])),proposed=new Map<string,bigint>();
   for(const l of lines){if(!l.originalLineId||!byId.has(l.originalLineId))throw new Error("Each credit note line must reference an original invoice line.");const src=byId.get(l.originalLineId)!;if(src.revenueAccountId!==l.revenueAccountId||(l.taxAmount&&src.taxLiabilityAccountId!==l.taxLiabilityAccountId))throw new Error("Credit note accounts must match the original invoice line.");proposed.set(src.id,(proposed.get(src.id)??0n)+documentLineTotal(l));}
   for(const [lineId,amount] of proposed){const src=byId.get(lineId)!;if(BigInt(await u.sumIssuedCreditForLine(lineId))+amount>documentLineTotal(src))throw new Error("Cumulative credit notes cannot exceed the original invoice line.");}
   await u.insertDocument(d);await u.insertDocumentLines(lines);await u.appendAuditEvent({id:this.id(),scope:d.scope,aggregateType:"document",aggregateId:d.id,eventType:"credit_note.draft_created",actorId:d.createdBy,occurredAt:d.recordedAt,metadata:{originalInvoiceId:original.id,totalMinor:d.totalMinor}});return d;});
 }
 private makeDoc(i:CreateInvoiceInput|CreateCreditNoteInput,kind:"invoice"|"credit_note",total:string,original?:string,ar?:string):ReceivablesDocument{
  const key=safeKey(i.idempotencyKey);safeId(i.id,"Document ID");safeId(i.partyId,"Party ID");validateDocumentDates(i.issueDate,i.dueDate,i.effectiveDate);
  if(!i.documentNumber.trim()||!i.createdBy.trim()||!i.currencyPolicyVersion.trim()||!/^[A-Z]{3}$/.test(i.currency)||!Number.isInteger(i.currencyScale)||i.currencyScale<0||i.currencyScale>6)throw new Error("Document number, creator or currency precision policy is invalid.");
  const receivable=kind==="invoice"?(i as CreateInvoiceInput).receivableAccountId:ar;if(!receivable?.trim())throw new Error("Receivable control account is required.");
  return{id:i.id,scope:i.scope,kind,partyId:i.partyId,documentNumber:i.documentNumber,status:"draft",issueDate:i.issueDate,dueDate:i.dueDate,effectiveDate:i.effectiveDate,recordedAt:i.recordedAt,calendarSystem:i.calendarSystem,calendarAlgorithmVersion:i.calendarAlgorithmVersion,currency:i.currency,currencyPolicyVersion:i.currencyPolicyVersion,currencyScale:i.currencyScale,totalMinor:total,idempotencyKey:key,createdBy:i.createdBy,...(receivable?{receivableAccountId:receivable}:{}),...(original?{originalDocumentId:original}:{}),...(i.memo?{memo:i.memo}:{})};
 }
 async issueInvoice(s:AccountingScope,id:string,actor:string){return this.issueSalesDocument(s,id,actor,"invoice");}
 async issueCreditNote(s:AccountingScope,id:string,actor:string){return this.issueSalesDocument(s,id,actor,"credit_note");}
 private async issueSalesDocument(s:AccountingScope,id:string,actor:string,kind:"invoice"|"credit_note"|"supplier_bill"):Promise<ReceivablesDocument>{
  return this.repo.transaction(async u=>{const d=await u.findDocument(s,id);if(!d||d.kind!==kind)throw new Error("Sales document not found in this accounting scope.");if(["issued","partially_settled","settled"].includes(d.status))return d;if(d.status!=="draft"&&d.status!=="pending_approval")throw new Error("Only a draft or pending-approval document can be issued.");
   const lines=await u.listDocumentLines(id);await assertDocumentPostingReady(u,d,lines);
   if(kind==="credit_note"&&d.originalDocumentId){const original=await u.findDocument(s,d.originalDocumentId);if(!original)throw new Error("Original document is missing.");const originalLines=await u.listDocumentLines(original.id),byId=new Map(originalLines.map(x=>[x.id,x])),proposed=new Map<string,bigint>();for(const line of lines){const source=byId.get(line.originalLineId??"");if(!source)throw new Error("Credit note line must reference an original line.");if(d.payableAccountId?(source.expenseAccountId!==line.expenseAccountId||(line.taxAmount&&source.recoverableTaxAccountId!==line.recoverableTaxAccountId)):(source.revenueAccountId!==line.revenueAccountId||(line.taxAmount&&source.taxLiabilityAccountId!==line.taxLiabilityAccountId)))throw new Error("Credit note accounts must match the original line.");proposed.set(source.id,(proposed.get(source.id)??0n)+documentLineTotal(line));}for(const [lineId,amount] of proposed){const source=byId.get(lineId)!;if(BigInt(await u.sumIssuedCreditForLine(lineId))+amount>documentLineTotal(source))throw new Error("Cumulative credit notes cannot exceed the original line.");}}
   const result=await u.postAccountingCommand(kind==="supplier_bill"?supplierBillCommand(d,lines,d.createdBy):(kind==="credit_note"&&d.payableAccountId?supplierCreditNoteCommand(d,lines,d.createdBy):invoiceCommand(d,lines,d.createdBy)));const next={...d,status:result.status==="pending_approval"?"pending_approval" as const:"issued" as const};
   if(!await u.updateDocument(next,d.status))throw new Error("Document changed concurrently; retry issuance.");
   if(kind==="credit_note"&&next.status==="issued"&&d.originalDocumentId){const original=await u.findDocument(s,d.originalDocumentId);if(original){const exposure=BigInt(await u.sumPostedAllocations(original.id))+BigInt(await u.sumIssuedCredits(original.id));const originalStatus=exposure>=BigInt(original.totalMinor)?"settled" as const:exposure>0n?"partially_settled" as const:original.status;if(originalStatus!==original.status)await u.updateDocument({...original,status:originalStatus},original.status);}}
   await u.appendAuditEvent({id:this.id(),scope:s,aggregateType:"document",aggregateId:id,eventType:next.status==="issued"?kind+".issued":kind+".pending_approval",actorId:actor,occurredAt:this.now(),metadata:{postingStatus:result.status}});
   await u.enqueueOutboxEvent({idempotencyKey:"ar-document:"+id+":"+next.status,aggregateId:id,eventType:"receivables.document."+next.status,occurredAt:this.now(),payload:{documentId:id,status:next.status}});return next;});
 }
 async resumePendingSalesDocument(s:AccountingScope,id:string,checker:string):Promise<ReceivablesDocument>{
  return this.repo.transaction(async u=>{const d=await u.findDocument(s,id);if(!d||!["invoice","credit_note","supplier_bill"].includes(d.kind))throw new Error("Accounting document not found.");if(["issued","partially_settled","settled"].includes(d.status))return d;if(d.status!=="pending_approval")throw new Error("Sales document is not pending approval.");
   const lines=await u.listDocumentLines(id);await assertDocumentPostingReady(u,d,lines);
   if(d.kind==="credit_note"&&d.originalDocumentId){const original=await u.findDocument(s,d.originalDocumentId);if(!original)throw new Error("Original document is missing.");const originalLines=await u.listDocumentLines(original.id),byId=new Map(originalLines.map(x=>[x.id,x])),proposed=new Map<string,bigint>();for(const line of lines){const source=byId.get(line.originalLineId??"");if(!source)throw new Error("Credit note line must reference an original line.");if(d.payableAccountId?(source.expenseAccountId!==line.expenseAccountId||(line.taxAmount&&source.recoverableTaxAccountId!==line.recoverableTaxAccountId)):(source.revenueAccountId!==line.revenueAccountId||(line.taxAmount&&source.taxLiabilityAccountId!==line.taxLiabilityAccountId)))throw new Error("Credit note accounts must match the original line.");proposed.set(source.id,(proposed.get(source.id)??0n)+documentLineTotal(line));}for(const [lineId,amount] of proposed){const source=byId.get(lineId)!;if(BigInt(await u.sumIssuedCreditForLine(lineId))+amount>documentLineTotal(source))throw new Error("Cumulative credit notes cannot exceed the original line.");}}
   const result:AccountingCommandPostResult=await u.postAccountingCommand(d.kind==="supplier_bill"?supplierBillCommand(d,lines,d.createdBy):(d.kind==="credit_note"&&d.payableAccountId?supplierCreditNoteCommand(d,lines,d.createdBy):invoiceCommand(d,lines,d.createdBy)));const next={...d,status:result.status==="pending_approval"?"pending_approval" as const:"issued" as const};
   if(!await u.updateDocument(next,"pending_approval"))throw new Error("Pending document changed concurrently.");
   if(d.kind==="credit_note"&&next.status==="issued"&&d.originalDocumentId){const original=await u.findDocument(s,d.originalDocumentId);if(original){const exposure=BigInt(await u.sumPostedAllocations(original.id))+BigInt(await u.sumIssuedCredits(original.id));const originalStatus=exposure>=BigInt(original.totalMinor)?"settled" as const:exposure>0n?"partially_settled" as const:original.status;if(originalStatus!==original.status)await u.updateDocument({...original,status:originalStatus},original.status);}}
   await u.appendAuditEvent({id:this.id(),scope:s,aggregateType:"document",aggregateId:id,eventType:"sales_document.approval_replayed",actorId:checker,occurredAt:this.now(),metadata:{postingStatus:result.status}});return next;});
 }
 async voidDraft(s:AccountingScope,id:string,actor:string,reason:string):Promise<ReceivablesDocument>{
  if(!reason.trim())throw new Error("A reason is required to void a draft.");return this.repo.transaction(async u=>{const d=await u.findDocument(s,id);if(!d||!["invoice","credit_note","supplier_bill"].includes(d.kind)||d.status!=="draft")throw new Error("Only an unissued sales draft can be voided; issued documents require a credit note.");
   const next={...d,status:"voided" as const};if(!await u.updateDocument(next,"draft"))throw new Error("Document changed concurrently.");await u.appendAuditEvent({id:this.id(),scope:s,aggregateType:"document",aggregateId:id,eventType:"document.voided",actorId:actor,occurredAt:this.now(),metadata:{reason}});return next;});
 }
 async receivePayment(i:ReceivePaymentInput):Promise<ReceivablesReceipt>{return this.recordSettlement(i,"customer_receipt");}
 async paySupplier(i:PaySupplierInput):Promise<ReceivablesReceipt>{return this.recordSettlement(i,"supplier_payment");}
 private async recordSettlement(i:ReceivePaymentInput,direction:"customer_receipt"|"supplier_payment"):Promise<ReceivablesReceipt>{
  safeKey(i.idempotencyKey);safeId(i.id,"Settlement ID");positive(i.amountMinor,"Settlement amount");
  if(!i.documentNumber.trim()||!i.cashAccountId.trim()||!i.createdBy.trim())throw new Error("Settlement number, cash/bank account and creator are required.");
  validateDocumentDates(i.effectiveDate,i.effectiveDate,i.effectiveDate);
  if(!Number.isFinite(Date.parse(i.recordedAt))||!/(Z|[+-]\\d{2}:\\d{2})$/.test(i.recordedAt))throw new Error("Settlement recordedAt requires UTC or an explicit offset.");
  if(!i.allocations.length)throw new Error("A settlement requires at least one document allocation.");
  for(const a of i.allocations)positive(a.amountMinor,"Allocation amount");
  const allocated=sum(i.allocations.map(a=>BigInt(a.amountMinor)));
  if(allocated!==BigInt(i.amountMinor))throw new Error("Unapplied receipts/payments require a separately configured advance liability/asset account and are not accepted in this release.");
  const grouped=new Map<string,bigint>();for(const a of i.allocations)grouped.set(a.invoiceId,(grouped.get(a.invoiceId)??0n)+BigInt(a.amountMinor));
  const requests=[...grouped.entries()].map(([invoiceId,n])=>({invoiceId,amountMinor:n.toString()}));
  return this.repo.transaction(async u=>{
   const prior=await u.findReceiptByIdempotency(i.scope,i.idempotencyKey);
   if(prior){
    const priorAllocations=(await u.listReceiptAllocations(prior.id)).map(a=>({invoiceId:a.invoiceId,amountMinor:a.amountMinor})).sort((a,b)=>a.invoiceId.localeCompare(b.invoiceId));
    const expected=[...requests].sort((a,b)=>a.invoiceId.localeCompare(b.invoiceId));
    if(prior.id!==i.id||prior.direction!==(direction)||prior.partyId!==i.partyId||prior.documentNumber!==i.documentNumber||prior.amountMinor!==i.amountMinor||prior.currency!==i.currency||prior.currencyPolicyVersion!==i.currencyPolicyVersion||prior.currencyScale!==i.currencyScale||prior.cashAccountId!==i.cashAccountId||prior.effectiveDate!==i.effectiveDate||!same(priorAllocations,expected))throw new Error("Settlement idempotency key conflicts with different payment or allocation content.");
    return prior;
   }
   const p=await u.findParty(i.scope,i.partyId);
   const requiredParty=direction==="supplier_payment"?"supplier":"customer";
   if(!p||p.status!=="active"||!(p.kind===requiredParty||p.kind==="both"))throw new Error("An active "+requiredParty+" party is required.");
   const documents:ReceivablesDocument[]=[];
   for(const a of requests){
    const d=await u.findDocument(i.scope,a.invoiceId),requiredKind=direction==="supplier_payment"?"supplier_bill":"invoice";
    if(!d||d.kind!==requiredKind||!["issued","partially_settled"].includes(d.status))throw new Error("Allocation target must be an issued, unsettled "+requiredKind+" in this scope.");
    const control=direction==="supplier_payment"?d.payableAccountId:d.receivableAccountId;
    if(d.partyId!==i.partyId||d.currency!==i.currency||d.currencyPolicyVersion!==i.currencyPolicyVersion||d.currencyScale!==i.currencyScale||!control)throw new Error("Settlement party, control account and currency precision must match every document.");
    if(BigInt(await u.sumPostedAllocations(d.id))+BigInt(await u.sumIssuedCredits(d.id))+BigInt(a.amountMinor)>BigInt(d.totalMinor))throw new Error("Allocation exceeds document remaining balance.");
    documents.push(d);
   }
   const r:ReceivablesReceipt={id:i.id,scope:i.scope,partyId:i.partyId,documentNumber:i.documentNumber,status:"posted",direction,currency:i.currency,currencyPolicyVersion:i.currencyPolicyVersion,currencyScale:i.currencyScale,amountMinor:i.amountMinor,cashAccountId:i.cashAccountId,effectiveDate:i.effectiveDate,recordedAt:i.recordedAt,calendarSystem:i.calendarSystem,calendarAlgorithmVersion:i.calendarAlgorithmVersion,idempotencyKey:i.idempotencyKey,createdBy:i.createdBy};
   const allocs:PaymentAllocation[]=requests.map((a,n)=>({id:this.id(),receiptId:i.id,invoiceId:a.invoiceId,amountMinor:a.amountMinor,status:"pending",idempotencyKey:i.idempotencyKey+":"+n}));
   const functional=await u.findFunctionalCurrencyPolicy(i.scope,i.effectiveDate);
   if(!functional||functional.currency!==i.currency||functional.version!==i.currencyPolicyVersion||functional.scale!==i.currencyScale)throw new Error("Settlement posting requires a matching functional-currency policy; cross-currency posting is disabled.");
   const controlAccounts=documents.map(x=>direction==="supplier_payment"?x.payableAccountId!:x.receivableAccountId!);
   await u.assertPostingAccounts(i.scope,[i.cashAccountId,...controlAccounts],i.currency);
   const posting=await u.postAccountingCommand(receiptCommand(r,allocs,documents,i.createdBy));
   const saved={...r,status:posting.status==="pending_approval"?"pending_approval" as const:"posted" as const};
   await u.insertReceipt(saved);await u.insertAllocations(allocs);
   if(posting.status!=="pending_approval"){
    await u.updateAllocationsStatus(i.id,"pending","posted");
    for(const d of documents){const paid=BigInt(await u.sumPostedAllocations(d.id))+BigInt(await u.sumIssuedCredits(d.id));const status=paid>=BigInt(d.totalMinor)?"settled" as const:"partially_settled" as const;if(d.status!==status&&!await u.updateDocument({...d,status},d.status))throw new Error("Document settlement state changed concurrently.");}
   }
   await u.appendAuditEvent({id:this.id(),scope:i.scope,aggregateType:"receipt",aggregateId:i.id,eventType:direction+"."+saved.status,actorId:i.createdBy,occurredAt:this.now(),metadata:{amountMinor:i.amountMinor,allocationCount:allocs.length}});
   await u.enqueueOutboxEvent({idempotencyKey:direction+":"+i.id+":"+saved.status,aggregateId:i.id,eventType:"accounting."+direction+"."+saved.status,occurredAt:this.now(),payload:{settlementId:i.id,amountMinor:i.amountMinor}});
   return saved;
  });
 }
 async getPayablesAging(scope:AccountingScope,asOfDate:string):Promise<PayablesAgingReport>{
  validateDocumentDates(asOfDate,asOfDate,asOfDate);
  return this.repo.transaction(async u=>{const docs=await u.listDocuments(scope,"supplier_bill"),documents:PayablesAgingDocument[]=[],groups=new Map<string,{supplierId:string;supplierName:string;currency:string;currencyPolicyVersion:string;currencyScale:number;buckets:bigint[]}>();
   for(const d of docs){if(!["issued","partially_settled","settled"].includes(d.status)||d.effectiveDate>asOfDate)continue;const party=await u.findParty(scope,d.partyId);if(!party)throw new Error("Supplier party missing for payable aging document "+d.id);
    const paid=BigInt(await u.sumPostedAllocations(d.id,asOfDate)),credited=BigInt(await u.sumIssuedCredits(d.id,asOfDate)),outstanding=BigInt(d.totalMinor)-paid-credited;if(outstanding<0n)throw new Error("Payables exposure is negative; reconciliation is required for "+d.id);if(outstanding===0n)continue;
    const days=Math.max(0,Math.floor((Date.parse(asOfDate+"T00:00:00Z")-Date.parse(d.dueDate+"T00:00:00Z"))/86400000)),bucket:PayablesAgingDocument["bucket"]=days===0?"current":days<=30?"1_30":days<=60?"31_60":days<=90?"61_90":"91_plus";
    documents.push({documentId:d.id,documentNumber:d.documentNumber,supplierId:d.partyId,supplierName:party.displayName,dueDate:d.dueDate,currency:d.currency,currencyPolicyVersion:d.currencyPolicyVersion,currencyScale:d.currencyScale,originalMinor:d.totalMinor,paidMinor:paid.toString(),creditedMinor:credited.toString(),outstandingMinor:outstanding.toString(),daysPastDue:days,bucket});
    const key=[d.partyId,d.currency,d.currencyPolicyVersion,d.currencyScale].join("|");let g=groups.get(key);if(!g){g={supplierId:d.partyId,supplierName:party.displayName,currency:d.currency,currencyPolicyVersion:d.currencyPolicyVersion,currencyScale:d.currencyScale,buckets:[0n,0n,0n,0n,0n]};groups.set(key,g);}g.buckets[["current","1_30","31_60","61_90","91_plus"].indexOf(bucket)]!+=outstanding;
   }
   const suppliers:PayablesAgingSupplier[]=[...groups.values()].map(g=>({supplierId:g.supplierId,supplierName:g.supplierName,currency:g.currency,currencyPolicyVersion:g.currencyPolicyVersion,currencyScale:g.currencyScale,currentMinor:g.buckets[0]!.toString(),days1To30Minor:g.buckets[1]!.toString(),days31To60Minor:g.buckets[2]!.toString(),days61To90Minor:g.buckets[3]!.toString(),daysOver90Minor:g.buckets[4]!.toString(),totalOutstandingMinor:sum(g.buckets).toString()}));
   const totals=new Map<string,bigint>();for(const g of suppliers){const key=[g.currency,g.currencyPolicyVersion,g.currencyScale].join("|");totals.set(key,(totals.get(key)??0n)+BigInt(g.totalOutstandingMinor));}
   const totalsByCurrency=[...totals.entries()].map(([key,n])=>{const [currency,currencyPolicyVersion,scale]=key.split("|");return{currency:currency!,currencyPolicyVersion:currencyPolicyVersion!,currencyScale:Number(scale),outstandingMinor:n.toString()};});
   return{asOfDate,documents,suppliers,totalsByCurrency};});
 }
 async resumePendingReceipt(s:AccountingScope,receiptId:string,checker:string):Promise<ReceivablesReceipt>{
  return this.repo.transaction(async u=>{const r=await u.findReceipt(s,receiptId);if(!r)throw new Error("Receipt was not found in this accounting scope.");if(r.status==="posted")return r;
   const allocs=await u.listReceiptAllocations(r.id);if(!allocs.length)throw new Error("Pending receipt has no durable allocations.");
   const direction=r.direction??"customer_receipt",expectedKind=direction==="supplier_payment"?"supplier_bill":"invoice";
   const party=await u.findParty(s,r.partyId);if(!party||party.status!=="active"||!(party.kind===(direction==="supplier_payment"?"supplier":"customer")||party.kind==="both"))throw new Error("Settlement party is no longer eligible.");
   const invoices:ReceivablesDocument[]=[];for(const a of allocs){const d=await u.findDocument(s,a.invoiceId),control=d?(direction==="supplier_payment"?d.payableAccountId:d.receivableAccountId):undefined;
    if(!d||d.kind!==expectedKind||!["issued","partially_settled"].includes(d.status)||d.partyId!==r.partyId||d.currency!==r.currency||d.currencyPolicyVersion!==r.currencyPolicyVersion||d.currencyScale!==r.currencyScale||!control)throw new Error("Settlement allocation target is no longer eligible.");
    const remaining=BigInt(d.totalMinor)-BigInt(await u.sumPostedAllocations(d.id))-BigInt(await u.sumIssuedCredits(d.id));if(BigInt(a.amountMinor)>remaining)throw new Error("Settlement approval would over-allocate the remaining document balance.");invoices.push(d);}
   const functional=await u.findFunctionalCurrencyPolicy(s,r.effectiveDate);if(!functional||functional.currency!==r.currency||functional.version!==r.currencyPolicyVersion||functional.scale!==r.currencyScale)throw new Error("Receipt functional-currency policy no longer matches.");
   await u.assertPostingAccounts(s,[r.cashAccountId,...invoices.map(x=>direction==="supplier_payment"?x.payableAccountId!:x.receivableAccountId!)],r.currency);
   const result=await u.postAccountingCommand(receiptCommand(r,allocs,invoices,r.createdBy));if(result.status==="pending_approval")return r;
   const posted={...r,status:"posted" as const};if(!await u.updateReceipt(posted,"pending_approval"))throw new Error("Receipt approval state changed concurrently.");
   await u.updateAllocationsStatus(r.id,"pending","posted");
   for(const d of invoices){const exposure=BigInt(await u.sumPostedAllocations(d.id))+BigInt(await u.sumIssuedCredits(d.id));const status=exposure>=BigInt(d.totalMinor)?"settled" as const:"partially_settled" as const;if(d.status!==status&&!await u.updateDocument({...d,status},d.status))throw new Error("Invoice settlement state changed concurrently.");}
   await u.appendAuditEvent({id:this.id(),scope:s,aggregateType:"receipt",aggregateId:r.id,eventType:direction+".approval_recovered_and_posted",actorId:checker,occurredAt:this.now(),metadata:{allocationCount:allocs.length}});
   await u.enqueueOutboxEvent({idempotencyKey:direction+":"+r.id+":posted",aggregateId:r.id,eventType:"accounting."+direction+".posted",occurredAt:this.now(),payload:{receiptId:r.id,amountMinor:r.amountMinor}});
   return posted;});
 }
}
function sumLines(i:CreateInvoiceInput):bigint{
 safeKey(i.idempotencyKey);safeId(i.id,"Invoice ID");safeId(i.partyId,"Party ID");validateDocumentDates(i.issueDate,i.dueDate,i.effectiveDate);
 if(!i.lines.length)throw new Error("An invoice requires at least one line.");for(const l of i.lines)validateDocumentLine({...l,documentId:i.id},i.currency,i.currencyPolicyVersion,i.currencyScale);
 const total=sum(i.lines.map(l=>documentLineTotal({...l,documentId:i.id})));if(total<=0n)throw new Error("Invoice total must be positive.");return total;
}
