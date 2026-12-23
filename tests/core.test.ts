import {describe,it,expect,vi} from "vitest";
import {money,parseDecimalAmount,addMoney} from "../src/domain/money.js";
import {addEthiopianMonths,daysInEthiopianMonth,ethiopianToGregorian,gregorianToEthiopian,isEthiopianLeapYear} from "../src/calendar/ethiopian.js";
import {validateJournalEntry,validateReversal,type JournalEntryInput,type PostedJournalEntry} from "../src/ledger/ledger.js";
import {postJournalEntry,type LedgerRepository,type LedgerTransaction} from "../src/ledger/posting-service.js";
import {classifySyncConflict,createOutboxCommand} from "../src/offline/outbox.js";
import {authorizeIrokaRequest,type VerifiedIrokaPrincipal} from "../src/integration/iroka-contract.js";
import {assertProductionSecurityReady} from "../src/security/production-gates.js";
describe("money",()=>{it("uses integer minor units",()=>{expect(parseDecimalAmount("12.34","ETB").minorUnits).toBe(1234n);expect(()=>parseDecimalAmount("1.234","ETB")).toThrow();expect(addMoney(money(100n,"ETB"),money(25n,"ETB")).minorUnits).toBe(125n);});});
describe("Ethiopian calendar",()=>{it("handles Pagume and leap years",()=>{expect(isEthiopianLeapYear(2015)).toBe(true);expect(daysInEthiopianMonth(2015,13)).toBe(6);expect(daysInEthiopianMonth(2016,13)).toBe(5);});it("matches published 2012 E.C. new-year vector",()=>{expect(ethiopianToGregorian({year:2012,month:1,day:1})).toEqual({year:2019,month:9,day:12});});it("round-trips E.C. dates",()=>{const d={year:2016,month:1,day:1};expect(gregorianToEthiopian(ethiopianToGregorian(d))).toEqual(d);});it("adds months",()=>{expect(addEthiopianMonths({year:2016,month:13,day:5},1)).toEqual({year:2017,month:1,day:5});});});
describe("ledger",()=>{const e:JournalEntryInput={id:"j1",entityId:"personal",idempotencyKey:"once",effectiveDate:"2026-11-12",recordedAt:"2026-11-12T10:00:00Z",calendarSystem:"ETHIOPIAN",calendarAlgorithmVersion:"ec-jdn-beyene-kudlek-1",sourceReference:"manual",lines:[{accountId:"cash",currency:"ETB" as never,debitMinor:10000n,creditMinor:0n},{accountId:"income",currency:"ETB" as never,debitMinor:0n,creditMinor:10000n}]};it("accepts balanced entries",()=>expect(()=>validateJournalEntry(e)).not.toThrow());it("rejects unbalanced entries",()=>expect(()=>validateJournalEntry({...e,lines:[e.lines[0]!,{...e.lines[1]!,creditMinor:9000n}]})).toThrow(/unbalanced/i));});
describe("offline and IROKA",()=>{it("creates pending commands",()=>expect(createOutboxCommand({commandId:"c1",idempotencyKey:"once",aggregateId:"a1",aggregateVersion:1,commandType:"journal.post",payload:{},createdAt:"2026-11-12T10:00:00Z"}).status).toBe("pending"));it("classifies conflicts",()=>{expect(classifySyncConflict(3,2)).toBe("safe_to_apply");expect(classifySyncConflict(3,3)).toBe("already_applied");expect(classifySyncConflict(3,1)).toBe("conflict");});it("requires a verifier for IROKA scope authorization",async()=>{const principal={subjectId:"agent",issuer:"iroka",audience:"myfin" as const,scopes:["read:cashflow" as const],expiresAt:"2099-01-01T00:00:00Z"} as unknown as VerifiedIrokaPrincipal;const verifier={verifyAndValidate:async()=>principal};await expect(authorizeIrokaRequest("signed-token",{requestId:"r1",purpose:"forecast",dataMinimizationProfile:"cashflow-summary",payload:{}},verifier,"read:cashflow")).resolves.toMatchObject({requestId:"r1"});});it("blocks production without evidence",()=>expect(()=>assertProductionSecurityReady([])).toThrow(/not closed/i));});
describe("ledger reversal integrity",()=>{
 const original:PostedJournalEntry={id:"posted-1",entityId:"personal",idempotencyKey:"orig",effectiveDate:"2026-11-12",recordedAt:"2026-11-12T10:00:00Z",calendarSystem:"ETHIOPIAN",calendarAlgorithmVersion:"ec-v1",sourceReference:"manual",lines:[{accountId:"cash",currency:"ETB" as never,debitMinor:10000n,creditMinor:0n},{accountId:"income",currency:"ETB" as never,debitMinor:0n,creditMinor:10000n}],status:"posted",postedAt:"2026-11-12T10:01:00Z",contentHash:"a".repeat(64)};
 const reversal:JournalEntryInput={id:"reversal-1",entityId:"personal",idempotencyKey:"reverse-once",effectiveDate:"2026-11-13",recordedAt:"2026-11-13T10:00:00Z",calendarSystem:"ETHIOPIAN",calendarAlgorithmVersion:"ec-v1",sourceReference:"reversal",reversesEntryId:"posted-1",lines:[{accountId:"cash",currency:"ETB" as never,debitMinor:0n,creditMinor:10000n},{accountId:"income",currency:"ETB" as never,debitMinor:10000n,creditMinor:0n}]};
 it("requires reversal linkage and exact account-level inversion",()=>{expect(()=>validateReversal({reversesEntryId:original.id,reversalEntry:reversal},original)).not.toThrow();expect(()=>validateReversal({reversesEntryId:original.id,reversalEntry:(({reversesEntryId:_omit,...rest})=>rest)(reversal)},original)).toThrow(/reference/i);expect(()=>validateReversal({reversesEntryId:original.id,reversalEntry:{...reversal,lines:[{...reversal.lines[0]!,accountId:"income"},{...reversal.lines[1]!,accountId:"cash"}]}},original)).toThrow(/account/i);});
 it("rejects a reversal targeting another entity",()=>expect(()=>validateReversal({reversesEntryId:original.id,reversalEntry:{...reversal,entityId:"business"}},original)).toThrow(/entity/i));
 it("validates reversal against the original before repository insertion",async()=>{
  let inserted=0;
  const tx:LedgerTransaction={findPostedByIdempotencyKey:async()=>null,findPostedById:async id=>id===original.id?original:null,assertAccountsBelongToEntity:async()=>{},insertPostedEntry:async()=>{inserted++;}};
  const repo:LedgerRepository={transaction:async work=>work(tx)};
  const result=await postJournalEntry(reversal,repo,()=>"2026-11-13T10:02:00Z");
  expect(result.status).toBe("posted");expect(inserted).toBe(1);
  await expect(postJournalEntry({...reversal,reversesEntryId:"missing"},repo)).rejects.toThrow(/does not exist/i);
 });
});

describe("Capacitor SQLite integer binding",()=>{
 it("preserves signed 64-bit values without converting them to JavaScript numbers",async()=>{
  const run=vi.fn(async(_sql:string,_values:unknown[])=>({changes:{changes:1}}));
  const connection={run,execute:vi.fn(async()=>({changes:{changes:0}})),query:vi.fn(async()=>({values:[]})),beginTransaction:vi.fn(async()=>({})),commitTransaction:vi.fn(async()=>({})),rollbackTransaction:vi.fn(async()=>({})),close:vi.fn(async()=>({}))};
  const db=(await import("../src/storage/capacitor.js")).CapacitorSqliteDatabase.fromConnection(connection as never);
  await db.run("INSERT INTO amounts(value) VALUES(?)",[9223372036854775807n]);
  expect(run.mock.calls[0]?.[1]).toEqual(["9223372036854775807"]);
  await expect(db.run("INSERT INTO amounts(value) VALUES(?)",[9223372036854775808n])).rejects.toThrow(/signed 64-bit/);
 });
});
