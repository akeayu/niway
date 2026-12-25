import type { AccountingJournalCommand, AccountingScope, CurrencyAmount, CurrencyPolicy } from "./contracts.js";
import type { AccountingCommandPostResult } from "./posting-service.js";
export type PartyKind="customer"|"supplier"|"both";
export type ReceivablesDocumentKind="invoice"|"credit_note"|"receipt"|"supplier_bill";
export type ReceivablesDocumentStatus="draft"|"pending_approval"|"issued"|"partially_settled"|"settled"|"voided";
export type AllocationStatus="pending"|"posted"|"reversed";
export interface BusinessParty {readonly id:string;readonly scope:AccountingScope;readonly kind:PartyKind;readonly displayName:string;readonly legalName?:string;readonly taxIdentifier?:string;readonly email?:string;readonly phone?:string;readonly status:"active"|"inactive";readonly createdAt:string;readonly createdBy:string;}
export interface ReceivablesDocument {readonly id:string;readonly scope:AccountingScope;readonly kind:ReceivablesDocumentKind;readonly partyId:string;readonly documentNumber:string;readonly status:ReceivablesDocumentStatus;readonly issueDate:string;readonly dueDate:string;readonly effectiveDate:string;readonly recordedAt:string;readonly calendarSystem:"ETHIOPIAN"|"GREGORIAN";readonly calendarAlgorithmVersion:string;readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;readonly totalMinor:string;readonly idempotencyKey:string;readonly createdBy:string;readonly receivableAccountId?:string;readonly payableAccountId?:string;readonly originalDocumentId?:string;readonly memo?:string;}
export interface ReceivablesDocumentLine {readonly id:string;readonly documentId:string;readonly originalLineId?:string;readonly description:string;readonly netAmount:CurrencyAmount;readonly taxAmount?:CurrencyAmount;readonly revenueAccountId:string;readonly expenseAccountId?:string;readonly taxLiabilityAccountId?:string;readonly recoverableTaxAccountId?:string;}
export interface PaymentAllocation {readonly id:string;readonly receiptId:string;readonly invoiceId:string;readonly amountMinor:string;readonly status:AllocationStatus;readonly idempotencyKey:string;}
export interface PayablesAgingDocument {readonly documentId:string;readonly documentNumber:string;readonly supplierId:string;readonly supplierName:string;readonly dueDate:string;readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;readonly originalMinor:string;readonly paidMinor:string;readonly creditedMinor:string;readonly outstandingMinor:string;readonly daysPastDue:number;readonly bucket:"current"|"1_30"|"31_60"|"61_90"|"91_plus";}
export interface PayablesAgingSupplier {readonly supplierId:string;readonly supplierName:string;readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;readonly currentMinor:string;readonly days1To30Minor:string;readonly days31To60Minor:string;readonly days61To90Minor:string;readonly daysOver90Minor:string;readonly totalOutstandingMinor:string;}
export interface PayablesAgingReport {readonly asOfDate:string;readonly documents:readonly PayablesAgingDocument[];readonly suppliers:readonly PayablesAgingSupplier[];readonly totalsByCurrency:readonly {readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;readonly outstandingMinor:string}[];}
export interface ReceivablesReceipt {readonly id:string;readonly scope:AccountingScope;readonly partyId:string;readonly documentNumber:string;readonly status:"pending_approval"|"posted";readonly direction?:"customer_receipt"|"supplier_payment";readonly currency:string;readonly currencyPolicyVersion:string;readonly currencyScale:number;readonly amountMinor:string;readonly cashAccountId:string;readonly effectiveDate:string;readonly recordedAt:string;readonly calendarSystem:"ETHIOPIAN"|"GREGORIAN";readonly calendarAlgorithmVersion:string;readonly idempotencyKey:string;readonly createdBy:string;}
export interface ReceivablesAuditEvent {readonly id:string;readonly scope:AccountingScope;readonly aggregateType:"party"|"document"|"receipt";readonly aggregateId:string;readonly eventType:string;readonly actorId:string;readonly occurredAt:string;readonly metadata:Readonly<Record<string,string|number|boolean|null>>;}
/** Adapter must delegate to postAccountingJournalCommand on this same underlying DB transaction. */
export interface ReceivablesUnitOfWork {
 findParty(scope:AccountingScope,id:string):Promise<BusinessParty|null>;insertParty(p:BusinessParty):Promise<void>;
 findDocument(scope:AccountingScope,id:string):Promise<ReceivablesDocument|null>;findDocumentByIdempotency(scope:AccountingScope,key:string):Promise<ReceivablesDocument|null>;
 insertDocument(d:ReceivablesDocument):Promise<void>;updateDocument(d:ReceivablesDocument,expected:ReceivablesDocumentStatus):Promise<boolean>;
 listDocumentLines(id:string):Promise<readonly ReceivablesDocumentLine[]>;insertDocumentLines(lines:readonly ReceivablesDocumentLine[]):Promise<void>;
 sumPostedAllocations(invoiceId:string,asOfDate?:string):Promise<string>;sumIssuedCredits(invoiceId:string,asOfDate?:string):Promise<string>;sumIssuedCreditForLine(originalLineId:string,asOfDate?:string):Promise<string>;listDocuments(scope:AccountingScope,kind:"supplier_bill"):Promise<readonly ReceivablesDocument[]>;
 findFunctionalCurrencyPolicy(scope:AccountingScope,effectiveDate:string):Promise<CurrencyPolicy|null>;assertPostingAccounts(scope:AccountingScope,accountIds:readonly string[],currency:string):Promise<void>;
 findReceipt(scope:AccountingScope,id:string):Promise<ReceivablesReceipt|null>;findReceiptByIdempotency(scope:AccountingScope,key:string):Promise<ReceivablesReceipt|null>;insertReceipt(r:ReceivablesReceipt):Promise<void>;updateReceipt(r:ReceivablesReceipt,expected:"pending_approval"|"posted"):Promise<boolean>;listReceiptAllocations(receiptId:string):Promise<readonly PaymentAllocation[]>;
 updateAllocationsStatus(receiptId:string,expected:AllocationStatus,next:AllocationStatus):Promise<void>;insertAllocations(a:readonly PaymentAllocation[]):Promise<void>;
 postAccountingCommand(c:AccountingJournalCommand):Promise<AccountingCommandPostResult>;
 appendAuditEvent(e:ReceivablesAuditEvent):Promise<void>;enqueueOutboxEvent(e:{idempotencyKey:string;aggregateId:string;eventType:string;occurredAt:string;payload:Readonly<Record<string,unknown>>}):Promise<void>;
}
export interface ReceivablesRepository{transaction<T>(work:(u:ReceivablesUnitOfWork)=>Promise<T>):Promise<T>;}
export function validateParty(p:BusinessParty):void{
 text(p.id,"Party ID");text(p.displayName,"Party display name");text(p.createdBy,"Party creator");text(p.scope.workspaceId,"Workspace ID");text(p.scope.legalEntityId,"Legal entity ID");text(p.scope.accountingBookId,"Accounting book ID");
 if(!Number.isFinite(Date.parse(p.createdAt))||!/(Z|[+-]\d{2}:\d{2})$/.test(p.createdAt))throw new Error("Party timestamp requires UTC or an explicit offset.");
 if(p.email!==undefined&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email))throw new Error("Party email is invalid.");
 if(p.phone!==undefined&&!/^\+?[0-9 ()-]{6,24}$/.test(p.phone))throw new Error("Party phone is invalid.");
}
export function validateDocumentDates(issue:string,due:string,effective:string):void{
 for(const [label,value] of [["Issue date",issue],["Due date",due],["Effective date",effective]] as const)if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number.isNaN(Date.parse(value+"T00:00:00Z"))||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value)throw new Error(label+" must be a valid Gregorian ISO date.");
 if(due<issue)throw new Error("Due date cannot precede issue date.");
}
export function validateDocumentLine(l:ReceivablesDocumentLine,c:string,v:string,s:number):void{
 text(l.id,"Line ID");text(l.description,"Line description");text(l.revenueAccountId,"Revenue account ID");
 const check=(a:CurrencyAmount,n:string)=>{if(a.currency!==c||a.currencyPolicyVersion!==v||a.scale!==s||!/^(0|[1-9][0-9]*)$/.test(a.minorUnits))throw new Error(n+" does not match document currency precision policy.");};
 check(l.netAmount,"Net amount");if(BigInt(l.netAmount.minorUnits)<=0n)throw new Error("Invoice net amount must be positive.");
 if(l.taxAmount){check(l.taxAmount,"Tax amount");if(Boolean(l.taxLiabilityAccountId)===Boolean(l.recoverableTaxAccountId))throw new Error("Tax amount requires exactly one tax-liability or recoverable-tax account.");text(l.taxLiabilityAccountId??l.recoverableTaxAccountId??"","Tax account ID");}else if(l.taxLiabilityAccountId||l.recoverableTaxAccountId)throw new Error("Tax account requires an explicit tax amount.");
}
export const documentLineTotal=(l:ReceivablesDocumentLine)=>BigInt(l.netAmount.minorUnits)+BigInt(l.taxAmount?.minorUnits??"0");
function text(v:string,n:string){if(!v.trim())throw new Error(n+" is required.");}
