import type {CurrencyCode} from "../domain/money.js";
export type CalendarSystem="ETHIOPIAN"|"GREGORIAN";
export interface JournalLineInput { readonly accountId:string; readonly currency:CurrencyCode; readonly debitMinor:bigint; readonly creditMinor:bigint; readonly memo?:string }
export interface JournalEntryInput { readonly id:string; readonly entityId:string; readonly idempotencyKey:string; readonly effectiveDate:string; readonly recordedAt:string; readonly calendarSystem:CalendarSystem; readonly calendarAlgorithmVersion:string; readonly sourceReference:string; readonly reversesEntryId?:string; readonly lines:readonly JournalLineInput[] }
export interface PostedJournalEntry extends JournalEntryInput { readonly status:"posted"; readonly postedAt:string; readonly contentHash:string }
export interface ReversalInput { readonly reversesEntryId:string; readonly reversalEntry:JournalEntryInput }
function required(v:string,n:string){if(!v.trim())throw new Error(n+" is required.");}
function timestamp(v:string){if(Number.isNaN(Date.parse(v))||!/(Z|[+-]\d{2}:\d{2})$/.test(v))throw new Error("Timestamp requires UTC or explicit offset.");}
function isoDate(v:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(Date.parse(v+"T00:00:00Z"))||new Date(v+"T00:00:00Z").toISOString().slice(0,10)!==v)throw new Error("Effective date must be a valid ISO Gregorian date.");}
export function validateJournalEntry(e:JournalEntryInput):void { required(e.id,"Journal ID");required(e.entityId,"Entity ID");required(e.idempotencyKey,"Idempotency key");required(e.sourceReference,"Source reference");if(e.reversesEntryId!==undefined)required(e.reversesEntryId,"Reversal target ID");isoDate(e.effectiveDate);timestamp(e.recordedAt);required(e.calendarAlgorithmVersion,"Calendar algorithm version");if(e.lines.length<2)throw new Error("At least two journal lines are required.");const sums=new Map<string,{d:bigint;c:bigint}>();for(const l of e.lines){required(l.accountId,"Account ID");if(l.debitMinor<0n||l.creditMinor<0n||(l.debitMinor===0n)===(l.creditMinor===0n))throw new Error("Each line must have exactly one positive debit or credit.");const s=sums.get(l.currency)??{d:0n,c:0n};s.d+=l.debitMinor;s.c+=l.creditMinor;sums.set(l.currency,s);}for(const [c,s] of sums)if(s.d!==s.c)throw new Error("Journal entry is unbalanced for "+c+".");}
export function createPostedEntry(e:JournalEntryInput,postedAt:string,contentHash:string):PostedJournalEntry {validateJournalEntry(e);timestamp(postedAt);if(!/^[a-f0-9]{64}$/i.test(contentHash))throw new Error("SHA-256 content hash required.");return Object.freeze({...e,lines:Object.freeze([...e.lines]),status:"posted",postedAt,contentHash});}
export function validateReversal(input:ReversalInput,original:PostedJournalEntry):void {
  if(input.reversesEntryId!==original.id)throw new Error("Reversal must reference the original posted entry.");
  const reversal=input.reversalEntry;
  if(reversal.reversesEntryId!==original.id)throw new Error("Reversal entry must persist its original-entry reference.");
  if(reversal.id===original.id||reversal.entityId!==original.entityId)throw new Error("Reversal must be a distinct entry in the original entity.");
  validateJournalEntry(reversal);
  const totals=(lines:readonly JournalLineInput[])=>{
    const m=new Map<string,{d:bigint;c:bigint}>();
    for(const l of lines){const key=l.accountId+"|"+l.currency;const s=m.get(key)??{d:0n,c:0n};s.d+=l.debitMinor;s.c+=l.creditMinor;m.set(key,s);}
    return m;
  };
  const a=totals(original.lines),b=totals(reversal.lines);
  if(a.size!==b.size)throw new Error("Reversal account/currency set differs.");
  for(const [key,s] of a){const r=b.get(key);if(!r||r.d!==s.c||r.c!==s.d)throw new Error("Reversal must exactly invert each original account and currency.");}
}
