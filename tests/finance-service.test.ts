import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { applyMigrations, type SqliteDatabase } from "../src/storage/sqlite.js";
import { FinanceService } from "../src/finance/finance-service.js";
import { BudgetService } from "../src/finance/budget-service.js";
import type { AsyncSqliteDatabase, SqlRunResult, SqlValue } from "../src/storage/capacitor.js";

class AsyncNodeSqlite implements AsyncSqliteDatabase {
  constructor(private readonly native: DatabaseSync) {}
  async execute(sql:string):Promise<void>{this.native.exec(sql);}
  async run(sql:string,values:readonly SqlValue[]=[]):Promise<SqlRunResult>{
    const result=this.native.prepare(sql).run(...values);
    return {changes:Number(result.changes),...(result.lastInsertRowid===undefined?{}:{lastId:Number(result.lastInsertRowid)})};
  }
  async query<T extends object>(sql:string,values:readonly SqlValue[]=[]):Promise<readonly T[]>{
    return this.native.prepare(sql).all(...values) as T[];
  }
  async transaction<T>(work:(db:AsyncSqliteDatabase)=>Promise<T>):Promise<T>{
    this.native.exec("BEGIN IMMEDIATE");
    try{const result=await work(this);this.native.exec("COMMIT");return result;}
    catch(error){try{this.native.exec("ROLLBACK");}catch{}throw error;}
  }
  async close():Promise<void>{this.native.close();}
}

class FaultingSqlite implements AsyncSqliteDatabase {
  constructor(private readonly inner:AsyncSqliteDatabase,private readonly fail:(sql:string)=>boolean){}
  execute(sql:string):Promise<void>{return this.inner.execute(sql);}
  run(sql:string,values:readonly SqlValue[]=[]):Promise<SqlRunResult>{
    if(this.fail(sql))throw new Error("injected durable-storage interruption");
    return this.inner.run(sql,values);
  }
  query<T extends object>(sql:string,values:readonly SqlValue[]=[]):Promise<readonly T[]>{return this.inner.query<T>(sql,values);}
  transaction<T>(work:(db:AsyncSqliteDatabase)=>Promise<T>):Promise<T>{
    return this.inner.transaction(tx=>work(new FaultingSqlite(tx,this.fail)));
  }
  close():Promise<void>{return this.inner.close();}
}

async function migrate(native:DatabaseSync):Promise<void>{
  const db=native as unknown as SqliteDatabase;
  const migrations=await Promise.all(["001_finance_and_outbox.sql","002_outbox_leases.sql","003_finance_command_receipts.sql","004_account_lifecycle.sql","005_budgets_goals_settings.sql","006_business_vault_registry.sql","007_chart_of_accounts_hierarchy.sql","008_accounting_audit_events.sql","009_legacy_entity_book_mapping.sql","010_accounting_uow_and_posting_guards.sql","011_finance_reversal_commands.sql","012_receivables_documents.sql"].map(async id=>({
    id,sql:await readFile(new URL("../migrations/"+id,import.meta.url),"utf8")
  })));
  applyMigrations(db,migrations);
}

describe("durable finance accounts and transactions",()=>{
  let native:DatabaseSync;
  let service:FinanceService;
  beforeEach(async()=>{
    native=new DatabaseSync(":memory:");
    await migrate(native);
    service=new FinanceService(new AsyncNodeSqlite(native));
    await service.initialize(["personal","business"]);
    await configureLegacyAccounting("personal");
    await configureLegacyAccounting("business");
  });
  afterEach(()=>native.close());

  async function configureLegacyAccounting(entityId:string, approval:{requireMakerChecker?:boolean;minimumApprovals?:number;allowSelfApproval?:boolean;version?:string;effectiveFrom?:string}={}):Promise<void>{
    const scope={workspaceId:"workspace:"+entityId,legalEntityId:"legal:"+entityId,branchId:null,accountingBookId:"book:"+entityId};
    native.prepare("INSERT OR REPLACE INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?,?)")
      .run(entityId,scope.workspaceId,scope.legalEntityId,scope.branchId,scope.accountingBookId,"test-map-v1","2026-01-01T00:00:00Z","test-admin");
    native.prepare("INSERT OR REPLACE INTO accounting_currency_policies(currency,version,scale,rounding_mode,effective_from,effective_to) VALUES(?,?,?,?,?,NULL)")
      .run("ETB","etb-v1",2,"half_even","2026-01-01");
    native.prepare("INSERT OR REPLACE INTO accounting_fiscal_periods(period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run("period-"+entityId,scope.workspaceId,scope.legalEntityId,scope.branchId,scope.accountingBookId,"2026-01-01","2026-12-31","open",1,"2026-01-01T00:00:00Z");
    native.prepare("INSERT OR REPLACE INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to) VALUES(?,?,?,?,?,?,?,?,?,?,NULL)")
      .run("policy-"+entityId,approval.version??"v1",scope.workspaceId,scope.legalEntityId,scope.branchId,scope.accountingBookId,approval.requireMakerChecker?1:0,approval.minimumApprovals??0,approval.allowSelfApproval===false?0:1,approval.effectiveFrom??"2026-01-01");
  }

  const transactionInput=(overrides:Partial<{
    entityId:"personal"|"business";type:"income"|"expense";amount:string;accountId:string;
    category:string;note:string;effectiveDate:string;calendarSystem:"ETHIOPIAN"|"GREGORIAN";idempotencyKey:string;
  }>={})=>({
    entityId:"personal" as const,type:"income" as const,amount:"1250.75",
    accountId:"cash",category:"Salary",note:"Monthly salary",
    effectiveDate:"2026-12-12",idempotencyKey:"retry-key-0001",...overrides
  });

  async function cashAccount():Promise<string>{
    const cash=(await service.listAccounts("personal")).find(x=>x.accountType==="asset"&&x.isPosting);
    if(!cash)throw new Error("personal cash account missing");
    return cash.id;
  }

  it("creates a personal workspace by default and does not provision a business before registration",async()=>{
    const fresh=new DatabaseSync(":memory:");
    await migrate(fresh);
    const personalFirst=new FinanceService(new AsyncNodeSqlite(fresh));
    await personalFirst.initialize();
    const entities=fresh.prepare("SELECT id FROM entities ORDER BY id").all() as {id:string}[];
    expect(entities.map(x=>x.id)).toEqual(["personal"]);
    expect(await personalFirst.listAccounts("business")).toHaveLength(0);
    expect((await personalFirst.listAccounts("personal")).length).toBeGreaterThan(0);
    fresh.close();
  });

  it("creates a distinct chart for each explicitly registered business entity",async()=>{
    const entityId="business:"+globalThis.crypto.randomUUID();
    await service.initialize([entityId]);
    const business=await service.listAccounts(entityId);
    const personal=await service.listAccounts("personal");
    expect(business.some(account=>account.code==="1110"&&account.name.includes("Raw materials"))).toBe(true);
    expect(business.some(account=>account.code==="1100"&&account.name.includes("Trade receivables"))).toBe(true);
    expect(business.map(account=>account.id)).not.toEqual(personal.map(account=>account.id));
    expect(await service.listAccounts("business:"+globalThis.crypto.randomUUID())).toHaveLength(0);
  });

  it("seeds distinct personal and business charts while preserving workspace isolation",async()=>{
    const personal=await service.listAccounts("personal");
    const business=await service.listAccounts("business");
    expect(personal.some(account=>account.code==="1030"&&account.name.includes("Digital wallet"))).toBe(true);
    const assetGroup=personal.find(account=>account.code==="ASSET-ETB-GROUP");
    expect(assetGroup).toMatchObject({isPosting:false,normalBalance:"debit"});
    expect(personal.find(account=>account.code==="1000")?.parentAccountId).toBe(assetGroup?.id);
    expect(business.some(account=>account.code==="1110"&&account.name.includes("Raw materials"))).toBe(true);
    expect(business.some(account=>account.code==="2110"&&account.name.includes("VAT payable"))).toBe(true);
    expect(personal.some(account=>account.code==="2110")).toBe(false);
    expect(business.some(account=>account.code==="1030")).toBe(false);
    expect(personal.map(account=>account.code+":"+account.name)).not.toEqual(business.map(account=>account.code+":"+account.name));
    await service.initialize();
    expect((await service.listAccounts("personal")).length).toBe(personal.length);
    expect((await service.listAccounts("business")).length).toBe(business.length);
  });

  it("corrects a posted transaction with one immutable balanced reversal",async()=>{
    const cash=await cashAccount();
    const original=await service.recordTransaction({entityId:"personal",type:"income",amount:"125.75",accountId:cash,category:"Test income",note:"Original entry",effectiveDate:"2026-12-12",idempotencyKey:"correction-original-001"});
    const reversal=await service.reverseTransaction("personal",original.id,"2026-12-13","correction-reversal-001");
    expect(reversal.reversesEntryId).toBe(original.id);
    expect(reversal.status).toBe("posted");
    expect(reversal.lines).toHaveLength(original.lines.length);
    expect(reversal.lines.map(line=>[line.accountId,line.debitMinor.toString(),line.creditMinor.toString()]).sort())
      .toEqual(original.lines.map(line=>[line.accountId,line.creditMinor.toString(),line.debitMinor.toString()]).sort());
    const replay=await service.reverseTransaction("personal",original.id,"2026-12-13","correction-reversal-001");
    expect(replay.id).toBe(reversal.id);
    await expect(service.reverseTransaction("personal",original.id,"2026-12-14","correction-reversal-002"))
      .rejects.toThrow(/already has a posted correction reversal/i);
    const entries=await service.listTransactions("personal");
    expect(entries.filter(entry=>entry.id===original.id||entry.id===reversal.id)).toHaveLength(2);
  });

  it("holds correction reversals for independent approval and recovers after checker approval",async()=>{
    const cash=await cashAccount();
    const original=await service.recordTransaction({entityId:"personal",type:"income",amount:"45.00",accountId:cash,category:"Approval base",effectiveDate:"2026-12-10",idempotencyKey:"reverse-approval-base-01"});
    native.prepare("UPDATE accounting_approval_policies SET version='reverse-mc-v2',require_maker_checker=1,minimum_approvals=1,allow_self_approval=0,effective_from='2026-12-01' WHERE policy_id='policy-personal'").run();
    await expect(service.reverseTransaction("personal",original.id,"2026-12-11","reverse-approval-command-01")).rejects.toThrow(/pending approval/i);
    const command=native.prepare("SELECT command_id FROM finance_commands WHERE idempotency_key=?").get("reverse-approval-command-01") as {command_id:string};
    expect(native.prepare("SELECT status FROM accounting_command_receipts WHERE command_id=?").get(command.command_id)).toMatchObject({status:"pending_approval"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE reverses_entry_id=? AND status='posted'").get(original.id)).toMatchObject({count:0});
    native.prepare("INSERT INTO accounting_approval_decisions(decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version) VALUES(?,?,?,?,?,?,?)")
      .run("reverse-checker-decision-01",command.command_id,"independent-checker","approved","Correction reviewed","2026-12-24T12:00:00Z","reverse-mc-v2");
    const recovery=await service.recoverPendingTransactions();
    expect(recovery).toEqual({processed:1,failed:0});
    expect(native.prepare("SELECT status,journal_entry_id FROM finance_commands WHERE command_id=?").get(command.command_id)).toMatchObject({status:"posted"});
    expect(native.prepare("SELECT status FROM accounting_command_receipts WHERE command_id=?").get(command.command_id)).toMatchObject({status:"posted"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE reverses_entry_id=? AND status='posted'").get(original.id)).toMatchObject({count:1});
  });

  it("rolls back a correction reversal atomically and recovers it without a duplicate",async()=>{
    const cash=await cashAccount();
    const original=await service.recordTransaction({entityId:"personal",type:"expense",amount:"18.25",accountId:cash,category:"Rollback base",effectiveDate:"2026-12-10",idempotencyKey:"reverse-rollback-base-01"});
    native.exec(`CREATE TRIGGER interrupt_reversal_receipt BEFORE UPDATE OF status ON finance_commands
      WHEN NEW.status='posted' AND NEW.command_type='transaction.reverse' BEGIN SELECT RAISE(ABORT,'simulate reversal interruption'); END`);
    await expect(service.reverseTransaction("personal",original.id,"2026-12-11","reverse-rollback-command-01")).rejects.toThrow(/simulate reversal interruption/i);
    const command=native.prepare("SELECT command_id,status FROM finance_commands WHERE idempotency_key=?").get("reverse-rollback-command-01") as {command_id:string;status:string};
    expect(command.status).toBe("pending");
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get("reverse-rollback-command-01")).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_command_receipts WHERE command_id=?").get(command.command_id)).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_posted_journals WHERE idempotency_key=?").get("reverse-rollback-command-01")).toMatchObject({count:0});
    native.exec("DROP TRIGGER interrupt_reversal_receipt");
    const restarted=new FinanceService(new AsyncNodeSqlite(native));
    expect(await restarted.recoverPendingTransactions()).toEqual({processed:1,failed:0});
    const recovered=await restarted.reverseTransaction("personal",original.id,"2026-12-11","reverse-rollback-command-01");
    expect(recovered.reversesEntryId).toBe(original.id);
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE reverses_entry_id=? AND status='posted'").get(original.id)).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_posted_journals WHERE idempotency_key=?").get("reverse-rollback-command-01")).toMatchObject({count:1});
  });

  it("rejects correction reversals in closed fiscal periods without partial posting",async()=>{
    const cash=await cashAccount();
    const original=await service.recordTransaction({entityId:"personal",type:"income",amount:"12.00",accountId:cash,category:"Closed period base",effectiveDate:"2026-12-10",idempotencyKey:"reverse-closed-base-01"});
    native.prepare("UPDATE accounting_fiscal_periods SET status='closed',version=version+1 WHERE period_id='period-personal'").run();
    await expect(service.reverseTransaction("personal",original.id,"2026-12-11","reverse-closed-period-01")).rejects.toThrow(/Fiscal period is closed/i);
    expect(native.prepare("SELECT status FROM finance_commands WHERE idempotency_key=?").get("reverse-closed-period-01")).toMatchObject({status:"pending"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_command_receipts WHERE idempotency_key=?").get("reverse-closed-period-01")).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE reverses_entry_id=? AND status='posted'").get(original.id)).toMatchObject({count:0});
  });

  it("seeds entities and default charts atomically and safely retries after interruption",async()=>{
    const fresh=new DatabaseSync(":memory:");
    await migrate(fresh);
    let accountInsertCount=0;
    const failing=new FaultingSqlite(new AsyncNodeSqlite(fresh),sql=>{
      if(sql.startsWith("INSERT INTO accounts"))return ++accountInsertCount===2;
      return false;
    });
    await expect(new FinanceService(failing).initialize()).rejects.toThrow(/injected durable-storage interruption/i);
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM entities").get()).toMatchObject({count:0});
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM accounts").get()).toMatchObject({count:0});
    const recovered=new FinanceService(new AsyncNodeSqlite(fresh));
    await recovered.initialize(["personal","business"]);
    await recovered.initialize(["personal","business"]);
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM entities").get()).toMatchObject({count:2});
    expect(fresh.prepare("SELECT COUNT(*) AS count FROM accounts").get()).toMatchObject({
      count:(await recovered.listAccounts("personal")).length+(await recovered.listAccounts("business")).length
    });
    fresh.close();
  });

  it("seeds the five standard accounting classes and common asset/liability accounts",async()=>{
    const accounts=await service.listAccounts("personal");
    expect(new Set(accounts.map(account=>account.accountType))).toEqual(new Set(["asset","liability","equity","income","expense"]));
    expect(accounts.map(account=>account.name)).toContain("ጥሬ ገንዘብ");
    expect(accounts.some(account=>account.name.includes("የባንክ"))).toBe(true);
    expect(accounts.some(account=>account.accountType==="liability")).toBe(true);
  });

  it("records Ethiopian calendar provenance while keeping canonical Gregorian dates",async()=>{
    const cash=await cashAccount();
    const posted=await service.recordTransaction(transactionInput({accountId:cash,calendarSystem:"ETHIOPIAN"}));
    expect(posted.calendarSystem).toBe("ETHIOPIAN");
    expect(posted.calendarAlgorithmVersion).toBe("ec-jdn-beyene-kudlek-1");
    expect(posted.effectiveDate).toBe("2026-12-12");
    expect(native.prepare("SELECT calendar_system FROM journal_entries WHERE id=?").get(posted.id)).toMatchObject({calendar_system:"ETHIOPIAN"});
  });

  it("creates separate personal and business account spaces",async()=>{
    const personal=await service.listAccounts("personal");
    const business=await service.listAccounts("business");
    expect(personal.map(x=>x.name)).toContain("ጥሬ ገንዘብ");
    expect(business.map(x=>x.name)).toContain("ጥሬ ገንዘብ");
    const created=await service.createAccount({entityId:"business",name:"Business Bank",accountType:"asset",currency:"ETB"});
    expect(created.entityId).toBe("business");
    expect((await service.listAccounts("personal")).some(x=>x.id===created.id)).toBe(false);
  });

  it("enforces immutable account identity and soft deactivation",async()=>{
    const account=await service.createAccount({entityId:"personal",name:"Lifecycle Test",accountType:"asset",currency:"ETB"});
    expect(await service.deactivateAccount("personal",account.id)).toBe(true);
    expect(await service.deactivateAccount("personal",account.id)).toBe(false);
    expect((await service.listAccounts("personal")).some(x=>x.id===account.id)).toBe(false);
    expect(()=>native.prepare("UPDATE accounts SET account_type='liability' WHERE id=?").run(account.id)).toThrow(/core identity fields are immutable/i);
    expect(()=>native.prepare("DELETE FROM accounts WHERE id=?").run(account.id)).toThrow(/cannot be deleted/i);
  });

  it("supports a non-posting parent and a posting child in the same account class",async()=>{
    const parent=await service.createAccount({entityId:"personal",name:"Current assets",accountType:"asset",isPosting:false,description:"Short-term resources"});
    const child=await service.createAccount({entityId:"personal",name:"Cash on hand",accountType:"asset",parentAccountId:parent.id});
    expect((await service.listAccounts("personal")).find(x=>x.id===parent.id)).toMatchObject({isPosting:false,description:"Short-term resources"});
    expect((await service.listAccounts("personal")).find(x=>x.id===child.id)).toMatchObject({parentAccountId:parent.id,isPosting:true,normalBalance:"debit"});
    await expect(service.createAccount({entityId:"personal",name:"Wrong class",accountType:"liability",parentAccountId:parent.id})).rejects.toThrow(/same account type/i);
    const usdParent=await service.createAccount({entityId:"personal",name:"USD cash group",accountType:"asset",currency:"USD",isPosting:false});
    await expect(service.createAccount({entityId:"personal",name:"ETB under USD",accountType:"asset",currency:"ETB",parentAccountId:usdParent.id})).rejects.toThrow(/same currency/i);
  });
  it("rejects circular parent changes and duplicate codes while preserving account IDs",async()=>{
    const parent=await service.createAccount({entityId:"personal",name:"Asset group",accountType:"asset",isPosting:false});
    const child=await service.createAccount({entityId:"personal",name:"Cash child",accountType:"asset",parentAccountId:parent.id});
    await expect(service.updateAccount("personal",parent.id,{name:"Asset group",code:parent.code,parentAccountId:child.id})).rejects.toThrow(/circular/i);
    await expect(service.updateAccount("personal",child.id,{name:"Cash child",code:parent.code,parentAccountId:parent.id})).rejects.toThrow(/already used/i);
    const edited=await service.updateAccount("personal",child.id,{name:"Operating cash",code:"A-1001",parentAccountId:parent.id});
    expect(edited).toMatchObject({id:child.id,name:"Operating cash",code:"A-1001"});
  });

  it("rolls posted balances up to grouping parents without double-posting to them",async()=>{
    const parent=await service.createAccount({entityId:"personal",name:"Cash group",accountType:"asset",isPosting:false});
    const child=await service.createAccount({entityId:"personal",name:"Cash child",accountType:"asset",parentAccountId:parent.id});
    await service.recordTransaction({entityId:"personal",type:"income",amount:"10.00",accountId:child.id,category:"COA rollup",idempotencyKey:"coa-rollup-test-01"});
    const balances=await service.listAccountBalances("personal");
    expect(balances.find(x=>x.accountId===parent.id)?.balanceMinor).toBe("1000");
    expect(balances.find(x=>x.accountId===child.id)?.balanceMinor).toBe("1000");
    await expect(service.recordTransaction({entityId:"personal",type:"income",amount:"1.00",accountId:parent.id,category:"Invalid group posting",idempotencyKey:"coa-group-posting-01"})).rejects.toThrow(/active asset account/i);
    await expect(service.deactivateAccount("personal",parent.id)).rejects.toThrow(/child accounts/i);
  });

  it("posts transfers between active asset accounts as balanced double-entry journals",async()=>{
    const source=await cashAccount();
    const destination=await service.createAccount({entityId:"personal",name:"Transfer Destination",accountType:"asset",currency:"ETB"});
    const posted=await service.recordTransaction({entityId:"personal",type:"transfer",amount:"25.50",accountId:source,targetAccountId:destination.id,category:"Transfer",idempotencyKey:"transfer-test-001"});
    expect(posted.lines).toMatchObject([
      {accountId:destination.id,debitMinor:2550n,creditMinor:0n},
      {accountId:source,debitMinor:0n,creditMinor:2550n}
    ]);
    expect((await service.listTransactions("personal")).filter(x=>x.type==="transfer")).toHaveLength(1);
  });

  it("persists balanced income and expense journals and reloads them after service recreation",async()=>{
    const cash=await cashAccount();
    const incomeEntry=await service.recordTransaction(transactionInput({accountId:cash}));
    const expenseEntry=await service.recordTransaction(transactionInput({accountId:cash,type:"expense",amount:"125.50",category:"Food",note:"Market",idempotencyKey:"expense-key-0001"}));
    expect(native.prepare("SELECT name,account_type FROM accounts WHERE id=?").get(incomeEntry.lines.find(line=>line.accountId!==cash)!.accountId)).toMatchObject({name:"Salary",account_type:"income"});
    expect(native.prepare("SELECT name,account_type FROM accounts WHERE id=?").get(expenseEntry.lines.find(line=>line.accountId!==cash)!.accountId)).toMatchObject({name:"Food",account_type:"expense"});
    const entries=native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE entity_id='personal' AND status='posted'").get() as {count:number};
    expect(entries.count).toBe(2);
    const imbalance=native.prepare("SELECT COUNT(*) AS count FROM (SELECT journal_entry_id,currency,SUM(debit_minor) d,SUM(credit_minor) c FROM journal_lines GROUP BY journal_entry_id,currency HAVING d<>c)").get() as {count:number};
    expect(imbalance.count).toBe(0);
    const reloaded=new FinanceService(new AsyncNodeSqlite(native));
    const transactions=await reloaded.listTransactions("personal");
    expect(transactions).toHaveLength(2);
    expect(transactions.find(x=>x.type==="income")?.amountMinor).toBe("125075");
  });

  it("replays the same command after service recreation without creating a duplicate journal",async()=>{
    const cash=await cashAccount();
    const input=transactionInput({accountId:cash});
    const first=await service.recordTransaction(input);
    const reloaded=new FinanceService(new AsyncNodeSqlite(native));
    await reloaded.initialize();
    const replay=await reloaded.recordTransaction(input);
    expect(replay.id).toBe(first.id);
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:1});
    expect(native.prepare("SELECT status,journal_entry_id FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({status:"posted",journal_entry_id:first.id});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_posted_journals WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({count:1});
    const financeCommand=native.prepare("SELECT command_id FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey) as {command_id:string};
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_uow_audit_events WHERE aggregate_id=?").get("journal-"+financeCommand.command_id)).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_outbox_events WHERE idempotency_key=?").get("accounting-journal-posted:"+financeCommand.command_id)).toMatchObject({count:1});
  });

  it("holds legacy finance commands for a distinct checker and recovers them after approval",async()=>{
    const cash=await cashAccount();
    native.prepare("INSERT INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to) VALUES(?,?,?,?,?,?,?,?,?,?,NULL)")
      .run("policy-personal","maker-checker-v2","workspace:personal","legal:personal",null,"book:personal",1,1,0,"2026-12-01");
    const input=transactionInput({accountId:cash,idempotencyKey:"approval-command-001"});
    await expect(service.recordTransaction(input)).rejects.toThrow(/pending approval/i);
    const command=native.prepare("SELECT command_id FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey) as {command_id:string};
    expect(native.prepare("SELECT status FROM accounting_command_receipts WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({status:"pending_approval"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:0});
    native.prepare("INSERT INTO accounting_approval_decisions(decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version) VALUES(?,?,?,?,?,?,?)")
      .run("checker-decision-001",command.command_id,"checker-user-1","approved","Independent review complete","2026-12-24T11:00:00Z","maker-checker-v2");
    const recovery=await service.recoverPendingTransactions();
    expect(recovery).toEqual({processed:1,failed:0});
    expect(native.prepare("SELECT status,journal_entry_id,last_error_code FROM finance_commands WHERE command_id=?").get(command.command_id))
      .toMatchObject({status:"posted",last_error_code:null});
    expect(native.prepare("SELECT status FROM accounting_command_receipts WHERE command_id=?").get(command.command_id)).toMatchObject({status:"posted"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:1});
  });

  it("rejects a closed fiscal period before creating any canonical or legacy posting",async()=>{
    const cash=await cashAccount();
    native.prepare("UPDATE accounting_fiscal_periods SET status='closed',version=version+1 WHERE period_id='period-personal'").run();
    const input=transactionInput({accountId:cash,idempotencyKey:"closed-period-001"});
    await expect(service.recordTransaction(input)).rejects.toThrow(/Fiscal period is closed/i);
    expect(native.prepare("SELECT status FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({status:"pending"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_command_receipts WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_posted_journals WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({count:0});
  });

  it("fails closed when a legacy entity has no explicit accounting book mapping",async()=>{
    const entityId="unmapped-entity";
    await service.initialize([entityId]);
    const account=(await service.listAccounts(entityId)).find(x=>x.accountType==="asset"&&x.isPosting)!;
    await expect(service.recordTransaction(transactionInput({entityId:entityId as "personal",accountId:account.id,idempotencyKey:"unmapped-entity-001"} as any)))
      .rejects.toThrow(/no explicitly verified accounting book mapping/i);
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE entity_id=? AND status='posted'").get(entityId)).toMatchObject({count:0});
  });

  it("rejects reuse of one idempotency key for a different payload",async()=>{
    const cash=await cashAccount();
    const input=transactionInput({accountId:cash});
    await service.recordTransaction(input);
    await expect(service.recordTransaction({...input,amount:"1250.76"})).rejects.toThrow(/different transaction payload/i);
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE status='posted'").get()).toMatchObject({count:1});
  });

  it("rolls back journal, receipt, audit and outbox together when the receipt update is interrupted",async()=>{
    const cash=await cashAccount();
    const input=transactionInput({accountId:cash});
    native.exec(`CREATE TRIGGER interrupt_command_receipt BEFORE UPDATE OF status ON finance_commands
      WHEN NEW.status='posted' BEGIN SELECT RAISE(ABORT,'simulate process interruption'); END`);
    await expect(service.recordTransaction(input)).rejects.toThrow(/simulate process interruption/i);
    expect(native.prepare("SELECT status FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({status:"pending"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_audit_events").get()).toMatchObject({count:0});
    expect(native.prepare("SELECT COUNT(*) AS count FROM sync_outbox").get()).toMatchObject({count:0});
    native.exec("DROP TRIGGER interrupt_command_receipt");
    const restarted=new FinanceService(new AsyncNodeSqlite(native));
    const recovery=await restarted.recoverPendingTransactions();
    expect(recovery).toEqual({processed:1,failed:0});
    expect(native.prepare("SELECT status FROM finance_commands WHERE idempotency_key=?").get(input.idempotencyKey)).toMatchObject({status:"posted"});
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_audit_events").get()).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM sync_outbox").get()).toMatchObject({count:1});
    await restarted.recordTransaction(input);
    expect(native.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE idempotency_key=? AND status='posted'").get(input.idempotencyKey)).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM accounting_audit_events").get()).toMatchObject({count:1});
    expect(native.prepare("SELECT COUNT(*) AS count FROM sync_outbox").get()).toMatchObject({count:1});
  });

  it("rejects a cash account from another workspace and invalid amounts",async()=>{
    const businessCash=(await service.listAccounts("business")).find(x=>x.accountType==="asset")!;
    await expect(service.recordTransaction(transactionInput({accountId:businessCash.id})))
      .rejects.toThrow(/choose an active asset account/i);
    const personalCash=await cashAccount();
    await expect(service.recordTransaction(transactionInput({accountId:personalCash,amount:"0",idempotencyKey:"invalid-key-0001"})))
      .rejects.toThrow(/greater than zero/i);
  });
});


describe("encrypted budget and savings domain", () => {
  let native: DatabaseSync;
  let budgets: BudgetService;
  beforeEach(async () => {
    native = new DatabaseSync(":memory:");
    await migrate(native);
    const finance = new FinanceService(new AsyncNodeSqlite(native));
    await finance.initialize();
    budgets = new BudgetService(new AsyncNodeSqlite(native));
  });
  afterEach(() => native.close());
  it("creates and lists budgets by workspace without leaking between entities", async () => {
    await budgets.createBudget({ entityId: "personal", name: "Food budget", category: "Food", amount: "2500.00", periodStart: "2026-12-01", periodEnd: "2026-12-31" });
    expect(await budgets.listBudgets("personal")).toHaveLength(1);
    expect(await budgets.listBudgets("business")).toHaveLength(0);
  });
  it("tracks savings contributions and completes a goal exactly at target", async () => {
    const goal = await budgets.createSavingsGoal({ entityId: "personal", name: "Emergency fund", targetAmount: "100.00" });
    const completed = await budgets.addSavingsContribution("personal", goal.id, "100.00");
    expect(completed.savedMinor).toBe("10000");
    expect(completed.status).toBe("completed");
    await expect(budgets.addSavingsContribution("personal", goal.id, "1.00")).rejects.toThrow(/unavailable/i);
  });
  it("rejects invalid date ranges and overfunding", async () => {
    await expect(budgets.createBudget({ entityId: "personal", name: "Bad dates", category: "Food", amount: "10", periodStart: "2026-12-31", periodEnd: "2026-12-01" })).rejects.toThrow(/must not precede/i);
    const goal = await budgets.createSavingsGoal({ entityId: "personal", name: "Trip fund", targetAmount: "10.00" });
    await expect(budgets.addSavingsContribution("personal", goal.id, "11.00")).rejects.toThrow(/exceeds/i);
  });
});


describe("ledger-derived account balances and net worth",()=>{
  let native:DatabaseSync;
  let service:FinanceService;
  beforeEach(async()=>{
    native=new DatabaseSync(":memory:");await migrate(native);service=new FinanceService(new AsyncNodeSqlite(native));await service.initialize(["personal","business"]);
    native.prepare("INSERT INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?,?)")
      .run("personal","workspace:personal","legal:personal",null,"book:personal","test-map-v1","2026-01-01T00:00:00Z","test-admin");
    native.prepare("INSERT INTO accounting_currency_policies(currency,version,scale,rounding_mode,effective_from,effective_to) VALUES(?,?,?,?,?,NULL)")
      .run("ETB","etb-v1",2,"half_even","2026-01-01");
    native.prepare("INSERT INTO accounting_fiscal_periods(period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run("period-personal","workspace:personal","legal:personal",null,"book:personal","2026-01-01","2026-12-31","open",1,"2026-01-01T00:00:00Z");
    native.prepare("INSERT INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to) VALUES(?,?,?,?,?,?,?,?,?,?,NULL)")
      .run("policy-personal","v1","workspace:personal","legal:personal",null,"book:personal",0,0,1,"2026-01-01");
  });
  afterEach(()=>native.close());
  it("calculates balances from journal lines and treats transfers as net-worth neutral",async()=>{
    const accounts=await service.listAccounts("personal");
    const cash=accounts.find(a=>a.accountType==="asset")!;
    const savings=await service.createAccount({entityId:"personal",name:"Savings",accountType:"asset",currency:"ETB"});
    await service.recordTransaction({entityId:"personal",type:"income",amount:"100.00",accountId:cash.id,category:"Salary",idempotencyKey:"balance-income-01"});
    await service.recordTransaction({entityId:"personal",type:"expense",amount:"25.00",accountId:cash.id,category:"Food",idempotencyKey:"balance-expense-01"});
    await service.recordTransaction({entityId:"personal",type:"transfer",amount:"20.00",accountId:cash.id,targetAccountId:savings.id,category:"Savings transfer",idempotencyKey:"balance-transfer-01"});
    // Draft journals are editable staging records and must never affect ledger-derived actuals.
    native.prepare("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference) VALUES(?,?,?,?,?,?,?,?)")
      .run("draft-only", "personal", "draft-only-key", "2026-12-12", "2026-12-12T08:00:00Z", "GREGORIAN", "gc-iso-1", "synthetic-draft");
    native.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("draft-only:1", "draft-only", "personal", cash.id, "ETB", 900000, 0);
    const income = (await service.listAccounts("personal")).find(account => account.accountType === "income")!;
    native.prepare("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor) VALUES(?,?,?,?,?,?,?)")
      .run("draft-only:2", "draft-only", "personal", income.id, "ETB", 0, 900000);
    const balances=await service.listAccountBalances("personal");
    expect(balances.find(a=>a.accountId===cash.id)?.balanceMinor).toBe("5500");
    expect(balances.find(a=>a.accountId===savings.id)?.balanceMinor).toBe("2000");
    const summary=(await service.getFinancialSummary("personal")).find(x=>x.currency==="ETB");
    expect(summary?.assetsMinor).toBe("7500");
    expect(summary?.netWorthMinor).toBe("7500");
    expect((await service.getFinancialSummary("business")).find(x=>x.currency==="ETB")?.netWorthMinor).toBe("0");
  });
});
