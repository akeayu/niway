import type {
  AccountingApprovalDecision, AccountingApprovalPolicy, AccountingAuditEvent, AccountingCommandReceipt,
  AccountingFiscalPeriod, AccountingJournalCommand, AccountingOutboxEvent, AccountingPostedJournal,
  AccountingRepository, AccountingScope, AccountingUnitOfWork, CurrencyPolicy, ExchangeRateSnapshot,
  LegacyEntityBookMapping
} from "./contracts.js";
import {
  validateCurrencyPolicy, validateExchangeRateSnapshot, validateLegacyEntityBookMapping
} from "./contracts.js";
import type { SqliteDatabase } from "../storage/sqlite.js";
import type { AsyncSqliteDatabase } from "../storage/capacitor.js";

export type SqlValue = string | number | bigint | null;
export interface AccountingSqliteAccountingSqliteExecutor {
  run(sql: string, values?: readonly SqlValue[]): Promise<number>;
  get<T extends object>(sql: string, values?: readonly SqlValue[]): Promise<T | null>;
  all<T extends object>(sql: string, values?: readonly SqlValue[]): Promise<readonly T[]>;
}
const json = (value: unknown) => JSON.stringify(value);
const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])) : value;
const same = (a: unknown, b: unknown) => json(canonical(a)) === json(canonical(b));
function scopeValues(scope: AccountingScope): SqlValue[] {
  return [scope.workspaceId, scope.legalEntityId, scope.branchId ?? null, scope.accountingBookId];
}
function mapScope(r: {workspace_id:string;legal_entity_id:string;branch_id:string|null;accounting_book_id:string}): AccountingScope {
  return {workspaceId:r.workspace_id,legalEntityId:r.legal_entity_id,...(r.branch_id?{branchId:r.branch_id}:{}),accountingBookId:r.accounting_book_id};
}
function conflict(name: string): never { throw new Error(name + " identifier was reused with different content."); }
function mapReceipt(r: any): AccountingCommandReceipt {
  return {commandId:r.command_id,idempotencyKey:r.idempotency_key,accountingBookId:r.accounting_book_id,payloadHash:r.payload_hash,status:r.status,revision:r.revision,...(r.journal_id?{journalId:r.journal_id}:{}),updatedAt:r.updated_at};
}
function mapPolicy(r: any): CurrencyPolicy {
  return {currency:r.currency,version:r.version,scale:r.scale,roundingMode:r.rounding_mode,effectiveFrom:r.effective_from,...(r.effective_to?{effectiveTo:r.effective_to}:{})};
}
function mapFx(r: any): ExchangeRateSnapshot {
  return {id:r.id,baseCurrency:r.base_currency,quoteCurrency:r.quote_currency,numerator:r.numerator,denominator:r.denominator,source:r.source,observedAt:r.observed_at,capturedAt:r.captured_at};
}
export function makeAccountingUnitOfWork(db: AccountingSqliteExecutor): AccountingUnitOfWork {
  return {
    async findLegacyEntityBookMapping(id) {
      const r=await db.get<any>("SELECT legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by FROM accounting_legacy_entity_book_mappings WHERE legacy_entity_id=?",[id]);
      return r?{legacyEntityId:r.legacy_entity_id,scope:{workspaceId:r.workspace_id,legalEntityId:r.legal_entity_id,...(r.branch_id?{branchId:r.branch_id}:{}),accountingBookId:r.accounting_book_id},mappingVersion:r.mapping_version,verifiedAt:r.verified_at,verifiedBy:r.verified_by}:null;
    },
    async findLegacyEntityBaseCurrency(id) {
      const r=await db.get<{base_currency:string}>("SELECT base_currency FROM entities WHERE id=?",[id]);
      return r?.base_currency as any ?? null;
    },
    async insertLegacyEntityBookMapping(m) {
      validateLegacyEntityBookMapping(m);
      const values=[m.legacyEntityId,...scopeValues(m.scope),m.mappingVersion,m.verifiedAt,m.verifiedBy];
      const n=await db.run("INSERT OR IGNORE INTO accounting_legacy_entity_book_mappings(legacy_entity_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,mapping_version,verified_at,verified_by) VALUES(?,?,?,?,?,?,?,?)",values);
      if(n===1)return "inserted";
      const existing=await this.findLegacyEntityBookMapping(m.legacyEntityId);
      if(!existing||!same(existing,m))return conflict("Legacy mapping");
      return "duplicate";
    },
    async findCommandReceipt(book,key) {
      const r=await db.get<any>("SELECT command_id,idempotency_key,accounting_book_id,payload_hash,status,revision,journal_id,updated_at FROM accounting_command_receipts WHERE accounting_book_id=? AND idempotency_key=?",[book,key]);
      return r?mapReceipt(r):null;
    },
    async findCurrencyPolicy(currency,version) {
      const r=await db.get<any>("SELECT currency,version,scale,rounding_mode,effective_from,effective_to FROM accounting_currency_policies WHERE currency=? AND version=?",[currency,version]);
      return r?mapPolicy(r):null;
    },
    async findEffectiveCurrencyPolicy(currency,date) {
      const r=await db.get<any>("SELECT currency,version,scale,rounding_mode,effective_from,effective_to FROM accounting_currency_policies WHERE currency=? AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY effective_from DESC,version DESC LIMIT 1",[currency,date,date]);
      return r?mapPolicy(r):null;
    },
    async insertCurrencyPolicy(p) {
      validateCurrencyPolicy(p);
      const n=await db.run("INSERT OR IGNORE INTO accounting_currency_policies(currency,version,scale,rounding_mode,effective_from,effective_to) VALUES(?,?,?,?,?,?)",[p.currency,p.version,p.scale,p.roundingMode,p.effectiveFrom,p.effectiveTo??null]);
      if(n===1)return "inserted";
      const existing=await this.findCurrencyPolicy(p.currency,p.version);
      if(!existing||!same(existing,p))return conflict("Currency policy");
      return "duplicate";
    },
    async findExchangeRateSnapshot(id) {
      const r=await db.get<any>("SELECT id,base_currency,quote_currency,numerator,denominator,source,observed_at,captured_at FROM accounting_exchange_rate_snapshots WHERE id=?",[id]);
      return r?mapFx(r):null;
    },
    async insertExchangeRateSnapshot(s) {
      validateExchangeRateSnapshot(s);
      const n=await db.run("INSERT OR IGNORE INTO accounting_exchange_rate_snapshots(id,base_currency,quote_currency,numerator,denominator,source,observed_at,captured_at) VALUES(?,?,?,?,?,?,?,?)",[s.id,s.baseCurrency,s.quoteCurrency,s.numerator,s.denominator,s.source,s.observedAt,s.capturedAt]);
      if(n===1)return "inserted";
      const existing=await this.findExchangeRateSnapshot(s.id);
      if(!existing||!same(existing,s))return conflict("Exchange-rate snapshot");
      return "duplicate";
    },
    async findFiscalPeriod(scope,date) {
      const r=await db.get<any>("SELECT period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at FROM accounting_fiscal_periods WHERE workspace_id=? AND legal_entity_id=? AND accounting_book_id=? AND (branch_id IS ? OR branch_id=?) AND start_date<=? AND end_date>=? ORDER BY version DESC LIMIT 1",[scope.workspaceId,scope.legalEntityId,scope.accountingBookId,scope.branchId??null,scope.branchId??null,date,date]);
      return r?{periodId:r.period_id,scope:mapScope(r),startDate:r.start_date,endDate:r.end_date,status:r.status,version:r.version,updatedAt:r.updated_at}:null;
    },
    async insertFiscalPeriod(p) {
      if(!p.periodId.trim()||!p.startDate.match(/^\d{4}-\d{2}-\d{2}$/)||!p.endDate.match(/^\d{4}-\d{2}-\d{2}$/)||p.endDate<p.startDate||!Number.isInteger(p.version)||p.version<1) throw new Error("Invalid fiscal period.");
      const n=await db.run("INSERT OR IGNORE INTO accounting_fiscal_periods(period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",[p.periodId,...scopeValues(p.scope),p.startDate,p.endDate,p.status,p.version,p.updatedAt]);
      if(n===1)return "inserted";
      const r=await db.get<any>("SELECT period_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,start_date,end_date,status,version,updated_at FROM accounting_fiscal_periods WHERE period_id=?",[p.periodId]);
      if(!r||!same({periodId:r.period_id,scope:mapScope(r),startDate:r.start_date,endDate:r.end_date,status:r.status,version:r.version,updatedAt:r.updated_at},p))return conflict("Fiscal period");
      return "duplicate";
    },
    async findApprovalPolicy(scope,date) {
      const r=await db.get<any>("SELECT policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to FROM accounting_approval_policies WHERE workspace_id=? AND legal_entity_id=? AND accounting_book_id=? AND (branch_id IS ? OR branch_id=?) AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY effective_from DESC LIMIT 1",[scope.workspaceId,scope.legalEntityId,scope.accountingBookId,scope.branchId??null,scope.branchId??null,date,date]);
      return r?{policyId:r.policy_id,version:r.version,scope:mapScope(r),requireMakerChecker:!!r.require_maker_checker,minimumApprovals:r.minimum_approvals,allowSelfApproval:!!r.allow_self_approval,effectiveFrom:r.effective_from,...(r.effective_to?{effectiveTo:r.effective_to}:{})}:null;
    },
    async insertApprovalPolicy(p) {
      if(!p.policyId.trim()||!p.version.trim()||!Number.isInteger(p.minimumApprovals)||p.minimumApprovals<0||p.minimumApprovals>10||!/^\d{4}-\d{2}-\d{2}$/.test(p.effectiveFrom)||(p.effectiveTo!==undefined&&p.effectiveTo<p.effectiveFrom)) throw new Error("Invalid accounting approval policy.");
      const n=await db.run("INSERT OR IGNORE INTO accounting_approval_policies(policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to) VALUES(?,?,?,?,?,?,?,?,?,?,?)",[p.policyId,p.version,...scopeValues(p.scope),p.requireMakerChecker?1:0,p.minimumApprovals,p.allowSelfApproval?1:0,p.effectiveFrom,p.effectiveTo??null]);
      if(n===1)return "inserted";
      const r=await db.get<any>("SELECT policy_id,version,workspace_id,legal_entity_id,branch_id,accounting_book_id,require_maker_checker,minimum_approvals,allow_self_approval,effective_from,effective_to FROM accounting_approval_policies WHERE policy_id=? AND version=?",[p.policyId,p.version]);
      const existing=r?{policyId:r.policy_id,version:r.version,scope:mapScope(r),requireMakerChecker:!!r.require_maker_checker,minimumApprovals:r.minimum_approvals,allowSelfApproval:!!r.allow_self_approval,effectiveFrom:r.effective_from,...(r.effective_to?{effectiveTo:r.effective_to}:{})}:null;
      if(!existing||!same(existing,p))return conflict("Approval policy");
      return "duplicate";
    },
    async listApprovalDecisions(commandId) {
      const rows=await db.all<any>("SELECT decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version FROM accounting_approval_decisions WHERE command_id=? ORDER BY decided_at,decision_id",[commandId]);
      return rows.map(r=>({decisionId:r.decision_id,commandId:r.command_id,actorId:r.actor_id,outcome:r.outcome,reason:r.reason,decidedAt:r.decided_at,policyVersion:r.policy_version}));
    },
    async insertApprovalDecision(d) {
      const n=await db.run("INSERT OR IGNORE INTO accounting_approval_decisions(decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version) VALUES(?,?,?,?,?,?,?)",[d.decisionId,d.commandId,d.actorId,d.outcome,d.reason,d.decidedAt,d.policyVersion]);
      if(n===1)return "inserted";
      const existing=await db.get<any>("SELECT decision_id,command_id,actor_id,outcome,reason,decided_at,policy_version FROM accounting_approval_decisions WHERE decision_id=?",[d.decisionId]);
      if(!existing||!same({decisionId:existing.decision_id,commandId:existing.command_id,actorId:existing.actor_id,outcome:existing.outcome,reason:existing.reason,decidedAt:existing.decided_at,policyVersion:existing.policy_version},d))return conflict("Approval decision");
      return "duplicate";
    },
    async insertCommandReceipt(r) {
      const n=await db.run("INSERT OR IGNORE INTO accounting_command_receipts(command_id,idempotency_key,accounting_book_id,payload_hash,status,revision,journal_id,updated_at) VALUES(?,?,?,?,?,?,?,?)",[r.commandId,r.idempotencyKey,r.accountingBookId,r.payloadHash,r.status,r.revision,r.journalId??null,r.updatedAt]);
      if(n===1)return "inserted";
      const existing=await this.findCommandReceipt(r.accountingBookId,r.idempotencyKey);
      if(!existing||!same(existing,r))return conflict("Command receipt");
      return "duplicate";
    },
    async updateCommandReceipt(r,expectedRevision) {
      const n=await db.run("UPDATE accounting_command_receipts SET status=?,revision=?,journal_id=?,updated_at=? WHERE command_id=? AND accounting_book_id=? AND revision=?",[r.status,r.revision,r.journalId??null,r.updatedAt,r.commandId,r.accountingBookId,expectedRevision]);
      return n===1;
    },
    async insertPostedJournal(j) {
      const n=await db.run("INSERT OR IGNORE INTO accounting_posted_journals(journal_id,accounting_book_id,idempotency_key,command_json,posted_at,content_hash) VALUES(?,?,?,?,?,?)",[j.journalId,j.command.scope.accountingBookId,j.command.idempotencyKey,json(j.command),j.postedAt,j.contentHash]);
      if(n===1)return;
      const r=await db.get<any>("SELECT journal_id,accounting_book_id,idempotency_key,command_json,posted_at,content_hash FROM accounting_posted_journals WHERE accounting_book_id=? AND idempotency_key=?",[j.command.scope.accountingBookId,j.command.idempotencyKey]);
      if(!r||r.journal_id!==j.journalId||r.command_json!==json(j.command)||r.posted_at!==j.postedAt||r.content_hash!==j.contentHash)conflict("Posted journal");
    },
    async appendAuditEvent(e) {
      const n=await db.run("INSERT OR IGNORE INTO accounting_uow_audit_events(event_id,workspace_id,legal_entity_id,branch_id,accounting_book_id,aggregate_type,aggregate_id,event_type,actor_id,occurred_at,reason,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",[e.eventId,...scopeValues(e.scope),e.aggregateType,e.aggregateId,e.eventType,e.actorId,e.occurredAt,e.reason??null,json(e.metadata)]);
      if(n===1)return;
      const r=await db.get<any>("SELECT workspace_id,legal_entity_id,branch_id,accounting_book_id,aggregate_type,aggregate_id,event_type,actor_id,occurred_at,reason,metadata_json FROM accounting_uow_audit_events WHERE event_id=?",[e.eventId]);
      if(!r||!same({scope:mapScope(r),aggregateType:r.aggregate_type,aggregateId:r.aggregate_id,eventType:r.event_type,actorId:r.actor_id,occurredAt:r.occurred_at,...(r.reason?{reason:r.reason}:{}),metadata:JSON.parse(r.metadata_json)},{scope:e.scope,aggregateType:e.aggregateType,aggregateId:e.aggregateId,eventType:e.eventType,actorId:e.actorId,occurredAt:e.occurredAt,...(e.reason?{reason:e.reason}:{}),metadata:e.metadata}))conflict("Accounting audit event");
    },
    async enqueueOutboxEvent(e) {
      const payload=json(e.payload);
      const n=await db.run("INSERT OR IGNORE INTO accounting_outbox_events(event_id,idempotency_key,aggregate_id,aggregate_version,event_type,occurred_at,payload_json) VALUES(?,?,?,?,?,?,?)",[e.eventId,e.idempotencyKey,e.aggregateId,e.aggregateVersion,e.eventType,e.occurredAt,payload]);
      if(n===1)return "inserted";
      const r=await db.get<any>("SELECT event_id,aggregate_id,aggregate_version,event_type,occurred_at,payload_json FROM accounting_outbox_events WHERE idempotency_key=?",[e.idempotencyKey]);
      if(!r||r.event_id!==e.eventId||r.aggregate_id!==e.aggregateId||r.aggregate_version!==e.aggregateVersion||r.event_type!==e.eventType||r.occurred_at!==e.occurredAt||r.payload_json!==payload)return conflict("Accounting outbox event");
      return "duplicate";
    },
    async persistLegacyFinancePosting(p) {
      const j=p.journal, c=p.command;
      if(j.entityId!==p.legacyEntityId||c.entityId!==p.legacyEntityId||j.id!==c.journalEntryId||j.idempotencyKey!==c.idempotencyKey)
        throw new Error("Legacy finance posting identity does not match its command.");
      const existing=await db.get<any>("SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,reverses_entry_id,status,posted_at,content_hash FROM journal_entries WHERE entity_id=? AND idempotency_key=?",[j.entityId,j.idempotencyKey]);
      if(existing){
        if(existing.id!==j.id||existing.entity_id!==j.entityId||existing.idempotency_key!==j.idempotencyKey||existing.effective_date!==j.effectiveDate||existing.recorded_at!==j.recordedAt||existing.calendar_system!==j.calendarSystem||existing.calendar_algorithm_version!==j.calendarAlgorithmVersion||existing.source_reference!==j.sourceReference||existing.reverses_entry_id!==(j.reversesEntryId??null)||existing.status!=="posted"||existing.content_hash!==j.contentHash)
          conflict("Legacy posted journal");
        const lines=await db.all<any>("SELECT account_id,currency,CAST(debit_minor AS TEXT) debit_minor,CAST(credit_minor AS TEXT) credit_minor,memo FROM journal_lines WHERE journal_entry_id=? ORDER BY id",[j.id]);
        const expected=[...j.lines].map((line,index)=>({id:j.id+":"+index,account_id:line.accountId,currency:line.currency,debit_minor:line.debitMinor,credit_minor:line.creditMinor,memo:line.memo??null}));
        const actual=await db.all<any>("SELECT id,account_id,currency,CAST(debit_minor AS TEXT) debit_minor,CAST(credit_minor AS TEXT) credit_minor,memo FROM journal_lines WHERE journal_entry_id=? ORDER BY id",[j.id]);
        if(!same(actual,expected))conflict("Legacy journal lines");
      } else {
        if(j.reversesEntryId){
          const original=await db.get<any>("SELECT id FROM journal_entries WHERE id=? AND entity_id=? AND status='posted'",[j.reversesEntryId,j.entityId]);
          if(!original)throw new Error("A correction reversal must reference an existing posted journal in the same entity.");
          const originalLines=await db.all<any>("SELECT account_id,currency,CAST(debit_minor AS TEXT) debit_minor,CAST(credit_minor AS TEXT) credit_minor FROM journal_lines WHERE journal_entry_id=? ORDER BY id",[j.reversesEntryId]);
          const expected=originalLines.map(line=>({account_id:line.account_id,currency:line.currency,debit_minor:line.credit_minor,credit_minor:line.debit_minor}));
          const actual=j.lines.map(line=>({account_id:line.accountId,currency:line.currency,debit_minor:line.debitMinor,credit_minor:line.creditMinor}));
          if(!same(actual,expected))throw new Error("Correction reversal lines must exactly invert the original posted journal.");
        }
        for(const line of j.lines){
          const account=await db.get<any>("SELECT id FROM accounts WHERE id=? AND entity_id=? AND currency=? AND is_posting=1"+(j.reversesEntryId?"":" AND is_active=1"),[line.accountId,j.entityId,line.currency]);
          if(!account)throw new Error("Legacy finance posting account is missing, inactive, non-posting, or outside its entity.");
        }
        const byId=await db.get<any>("SELECT id FROM journal_entries WHERE id=?",[j.id]);
        if(byId)conflict("Legacy journal ID");
        await db.run("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,reverses_entry_id,status,posted_at,content_hash) VALUES(?,?,?,?,?,?,?,?,?,'draft',NULL,NULL)",[j.id,j.entityId,j.idempotencyKey,j.effectiveDate,j.recordedAt,j.calendarSystem,j.calendarAlgorithmVersion,j.sourceReference,j.reversesEntryId??null]);
        for(const [index,line] of j.lines.entries()){
          await db.run("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor,memo) VALUES(?,?,?,?,?,?,?,?)",[j.id+":"+index,j.id,j.entityId,line.accountId,line.currency,line.debitMinor,line.creditMinor,line.memo??null]);
        }
        const updated=await db.run("UPDATE journal_entries SET status='posted',posted_at=?,content_hash=? WHERE id=? AND status='draft'",[j.postedAt,j.contentHash,j.id]);
        if(updated!==1)throw new Error("Legacy finance journal did not commit exactly one entry.");
      }
      const updated=await db.run("UPDATE finance_commands SET status='posted',journal_entry_id=?,updated_at=?,last_error_code=NULL WHERE command_id=? AND entity_id=? AND idempotency_key=? AND payload_hash=? AND status='pending'",[c.journalEntryId,c.updatedAt,c.commandId,c.entityId,c.idempotencyKey,c.payloadHash]);
      if(updated!==1){
        const row=await db.get<any>("SELECT status,journal_entry_id,entity_id,idempotency_key,payload_hash FROM finance_commands WHERE command_id=?",[c.commandId]);
        if(!row||row.status!=="posted"||row.journal_entry_id!==c.journalEntryId||row.entity_id!==c.entityId||row.idempotency_key!==c.idempotencyKey||row.payload_hash!==c.payloadHash)
          throw new Error("Legacy finance command receipt conflicts with the atomic posting.");
      }

      const auditEventId="audit_"+c.commandId;
      const auditMetadata=json({commandId:c.commandId,idempotencyKey:c.idempotencyKey,payloadHash:c.payloadHash,sourceReference:j.sourceReference});
      const auditChanges=await db.run("INSERT OR IGNORE INTO accounting_audit_events(event_id,entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json) VALUES(?,?,?,?,?,?,?)",[auditEventId,j.entityId,j.id,"journal.posted","system:local-finance-service",j.recordedAt,auditMetadata]);
      if(auditChanges!==1){
        const audit=await db.get<any>("SELECT entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json FROM accounting_audit_events WHERE event_id=?",[auditEventId]);
        if(!audit||audit.entity_id!==j.entityId||audit.aggregate_id!==j.id||audit.event_type!=="journal.posted"||audit.actor_id!=="system:local-finance-service"||audit.occurred_at!==j.recordedAt||audit.metadata_json!==auditMetadata)
          conflict("Legacy finance audit event");
      }
      const outboxCommandId="outbox_"+c.commandId;
      const outboxKey="ledger-post:"+c.idempotencyKey;
      const outboxPayload=json({journalEntryId:j.id,entityId:j.entityId,commandPayloadHash:c.payloadHash});
      const existingOutbox=await db.get<any>("SELECT command_id,aggregate_id,aggregate_version,command_type,payload_json,created_at FROM sync_outbox WHERE idempotency_key=?",[outboxKey]);
      if(existingOutbox){
        if(existingOutbox.command_id!==outboxCommandId||existingOutbox.aggregate_id!==j.id||existingOutbox.aggregate_version!==1||existingOutbox.command_type!=="journal.post"||existingOutbox.payload_json!==outboxPayload||existingOutbox.created_at!==j.recordedAt)
          conflict("Legacy finance outbox command");
      }else{
        await db.run("INSERT INTO sync_outbox(command_id,idempotency_key,aggregate_id,aggregate_version,command_type,payload_json,created_at,status,attempts) VALUES(?,?,?,?,?,?,?,'pending',0)",[outboxCommandId,outboxKey,j.id,1,"journal.post",outboxPayload,j.recordedAt]);
      }
    }
  };
}

/** Node SQLite implementation. One BEGIN IMMEDIATE transaction owns every UoW call. */
export class NodeSqliteAccountingRepository implements AccountingRepository {
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly db: SqliteDatabase) { this.db.exec("PRAGMA foreign_keys=ON"); }
  async transaction<T>(work:(unit:AccountingUnitOfWork)=>Promise<T>):Promise<T> {
    let release!:()=>void; const turn=new Promise<void>(resolve=>{release=resolve;});
    const previous=this.tail; this.tail=previous.then(()=>turn); await previous;
    const exec:Executor={
      run:async(sql,v=[])=>Number(this.db.prepare(sql).run(...v).changes),
      get:async<T extends object>(sql:string,v:readonly SqlValue[]=[])=>this.db.prepare(sql).get(...v) as T|null,
      all:async<T extends object>(sql:string,v:readonly SqlValue[]=[])=>this.db.prepare(sql).all(...v) as T[]
    };
    try {
      this.db.exec("BEGIN IMMEDIATE");
      const result=await work(makeAccountingUnitOfWork(exec));
      this.db.exec("COMMIT"); return result;
    } catch(error) {
      try{this.db.exec("ROLLBACK");}catch{/* preserve transaction failure */}
      throw error;
    } finally { release(); }
  }
}

/** Capacitor SQLite implementation. Every query runs on the transaction connection. */
export class CapacitorSqliteAccountingRepository implements AccountingRepository {
  constructor(private readonly db: AsyncSqliteDatabase) {}
  transaction<T>(work:(unit:AccountingUnitOfWork)=>Promise<T>):Promise<T> {
    return this.db.transaction(connection=>work(makeAccountingUnitOfWork({
      run:async(sql,v=[]) => (await connection.run(sql,v)).changes,
      get:async<T extends object>(sql:string,v:readonly SqlValue[]=[]) => (await connection.query<T>(sql,v))[0]??null,
      all:async<T extends object>(sql:string,v:readonly SqlValue[]=[]) => connection.query<T>(sql,v)
    })));
  }
}

export type AccountingPostingGuardResult =
  | { readonly status: "ready"; readonly period: AccountingFiscalPeriod; readonly policy: AccountingApprovalPolicy }
  | { readonly status: "pending_approval"; readonly period: AccountingFiscalPeriod; readonly policy: AccountingApprovalPolicy; readonly approvals: number };

/** Fail closed: a missing/closed period or missing policy never permits posting. */
export async function evaluateAccountingPostingGuards(
  unit: AccountingUnitOfWork, command: AccountingJournalCommand
): Promise<AccountingPostingGuardResult> {
  const currencies=new Map<string,string>();
  for(const line of command.lines){
    for(const amount of [line.transactionDebit,line.functionalDebit]){
      const policy=await unit.findCurrencyPolicy(amount.currency,amount.currencyPolicyVersion);
      if(!policy||policy.scale!==amount.scale||policy.effectiveFrom>command.effectiveDate||(policy.effectiveTo!==undefined&&policy.effectiveTo<command.effectiveDate))throw new Error("Journal references a missing, ineffective, or mismatched currency precision policy.");
      currencies.set(amount.currency,amount.currencyPolicyVersion);
    }
    if(line.exchangeRateId){
      const snapshot=await unit.findExchangeRateSnapshot(line.exchangeRateId);
      if(!snapshot||snapshot.baseCurrency!==line.transactionDebit.currency||snapshot.quoteCurrency!==line.functionalDebit.currency)
        throw new Error("Journal references a missing or mismatched exchange-rate snapshot.");
    }else if(line.transactionDebit.currency!==line.functionalDebit.currency){
      throw new Error("Foreign-currency journal line requires a persisted exchange-rate snapshot.");
    }
  }
  const period=await unit.findFiscalPeriod(command.scope,command.effectiveDate);
  if(!period)throw new Error("No fiscal period covers the journal effective date; posting is blocked.");
  if(period.status!=="open")throw new Error("Fiscal period is "+period.status+"; posting is blocked.");
  const policy=await unit.findApprovalPolicy(command.scope,command.effectiveDate);
  if(!policy)throw new Error("No effective approval policy exists for this accounting book; posting is blocked.");
  const decisions=await unit.listApprovalDecisions(command.commandId);
  if(decisions.some(d=>d.outcome==="rejected"))throw new Error("Accounting command has been rejected.");
  const approvals=decisions.filter(d=>d.outcome==="approved"&&d.policyVersion===policy.version);
  const uniqueActors=new Set(approvals.map(d=>d.actorId));
  if((policy.requireMakerChecker||!policy.allowSelfApproval)&&uniqueActors.has(command.actorId))uniqueActors.delete(command.actorId);
  const required=Math.max(policy.minimumApprovals,policy.requireMakerChecker?1:0);
  if(uniqueActors.size<required)return {status:"pending_approval",period,policy,approvals:uniqueActors.size};
  return {status:"ready",period,policy};
}
