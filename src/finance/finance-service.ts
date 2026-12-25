import { postJournalEntry, sha256Hex, journalEntryContentHash, type LedgerRepository } from "../ledger/posting-service.js";
import { postAccountingJournalCommand } from "../accounting/posting-service.js";
import { CapacitorSqliteAccountingRepository } from "../accounting/sqlite-repository.js";
import type { AccountingJournalCommand, LegacyFinancePosting } from "../accounting/contracts.js";
import type { CalendarSystem, JournalEntryInput, PostedJournalEntry } from "../ledger/ledger.js";
import type { AsyncSqliteDatabase } from "../storage/capacitor.js";
import { currencyCode, parseDecimalAmount } from "../domain/money.js";

export type FinanceEntity = string;
export type FinanceAccountType = "asset" | "liability" | "equity" | "income" | "expense";
export interface FinanceAccount {
  readonly id: string; readonly entityId: string; readonly code: string; readonly name: string;
  readonly accountType: FinanceAccountType; readonly currency: string; readonly isActive: boolean;
  readonly parentAccountId: string | null; readonly description: string; readonly normalBalance: "debit" | "credit"; readonly isPosting: boolean;
}
export interface FinanceAccountBalance { readonly accountId: string; readonly name: string; readonly accountType: FinanceAccountType; readonly currency: string; readonly balanceMinor: string; readonly isActive: boolean; }
export interface FinancialSummary { readonly currency: string; readonly assetsMinor: string; readonly liabilitiesMinor: string; readonly netWorthMinor: string; }
export interface FinanceTransaction {
  readonly id: string; readonly entityId: string; readonly type: "income" | "expense" | "transfer";
  readonly amountMinor: string; readonly currency: string; readonly effectiveDate: string;
  readonly recordedAt: string; readonly accountId: string; readonly category: string; readonly note: string;
  readonly isReversed?: boolean;
}
interface TransactionIntent {
  readonly entityId: FinanceEntity;
  readonly type: "income" | "expense" | "transfer";
  readonly targetAccountId?: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly accountId: string;
  readonly category: string;
  readonly note: string;
  readonly effectiveDate: string;
  readonly calendarSystem?: CalendarSystem;
}
interface StoredTransactionCommand {
  readonly version: 1;
  readonly intent: TransactionIntent;
  readonly journalEntryId: string;
  readonly recordedAt: string;
  readonly counterpartAccountId: string;
}
interface StoredReversalCommand {
  readonly version: 1;
  readonly kind: "reversal";
  readonly entityId: FinanceEntity;
  readonly originalEntryId: string;
  readonly entry: {
    readonly id: string;
    readonly effectiveDate: string;
    readonly recordedAt: string;
    readonly calendarSystem: "ETHIOPIAN" | "GREGORIAN";
    readonly calendarAlgorithmVersion: string;
    readonly sourceReference: string;
    readonly lines: readonly { readonly accountId: string; readonly currency: string; readonly debitMinor: string; readonly creditMinor: string; readonly memo?: string }[];
  };
}
interface FinanceCommandRow {
  readonly command_id: string;
  readonly entity_id: string;
  readonly idempotency_key: string;
  readonly payload_json: string;
  readonly payload_hash: string;
  readonly status: "pending" | "posted" | "rejected";
  readonly journal_entry_id: string | null;
}
const NOW = () => new Date().toISOString();
const ID = () => globalThis.crypto.randomUUID();

export class FinanceCommandPendingApprovalError extends Error {
  constructor(readonly commandId: string) {
    super("Finance command is pending approval; no legacy journal has been posted.");
    this.name = "FinanceCommandPendingApprovalError";
  }
}

function validateIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(key)) throw new Error("A stable transaction idempotency key (8–128 safe characters) is required.");
  return key;
}
function validateEffectiveDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value + "T00:00:00Z")) ||
      new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) {
    throw new Error("Effective date must be a valid ISO Gregorian date.");
  }
  return value;
}

export class FinanceService {
  private readonly accountingRepository: CapacitorSqliteAccountingRepository;
  constructor(private readonly db: AsyncSqliteDatabase) {
    this.accountingRepository = new CapacitorSqliteAccountingRepository(db);
  }

  /** Seeds only requested finance entities atomically; new users start personal-only. */
  async initialize(entities: readonly FinanceEntity[] = ["personal"], options: { entityProfiles?: Readonly<Record<string, { displayName?: string; baseCurrency?: string }>> } = {}): Promise<void> {
    await this.db.transaction(async connection => {
      for (const entityId of [...new Set(entities)]) {
        if (!/^[a-zA-Z0-9:_-]{2,96}$/.test(entityId)) throw new Error("Invalid finance entity identifier.");
        const entityProfile = options.entityProfiles?.[entityId];
        const entityName = entityProfile?.displayName ?? (entityId === "personal" ? "የግል ፋይናንስ" : "የንግድ ፋይናንስ");
        const entityCurrency = currencyCode(entityProfile?.baseCurrency ?? "ETB");
        const existing = await connection.query<{ id: string }>("SELECT id FROM entities WHERE id=?", [entityId]);
        if (!existing.length) {
          await connection.run("INSERT INTO entities(id,display_name,base_currency,created_at) VALUES(?,?,?,?)",
            [entityId, entityName, entityCurrency, NOW()]);
        } else if (entityProfile) {
          // Entity presentation/base currency may be corrected during provisioning;
          // account identities and posted ledger history remain immutable.
          await connection.run("UPDATE entities SET display_name=?,base_currency=? WHERE id=?",
            [entityName, entityCurrency, entityId]);
        }
        // Personal and business ledgers receive separate chart templates. Existing
        // account IDs and posted journal history are never deleted or rewritten.
        const personalDefaults: readonly [string,string,string,FinanceAccountType][] = [
          ["1000","ጥሬ ገንዘብ","ETB","asset"],
          ["1010","የባንክ ሂሳብ · Bank account","ETB","asset"],
          ["1100","የሚሰበሰብ የግል ሂሳብ · Personal receivables","ETB","asset"],
          ["1200","የግል ቁጠባ · Savings","ETB","asset"],
          ["1500","የግል ቋሚ ንብረት · Personal property","ETB","asset"],
          ["2000","የግል ብድር · Personal loans payable","ETB","liability"],
          ["2100","የክሬዲት ካርድ ዕዳ · Credit card payable","ETB","liability"],
          ["3000","የግል ካፒታል · Personal capital","ETB","equity"],
          ["3100","የተጠራቀመ የግል ሀብት · Personal reserves","ETB","equity"],
          ["4000","ደመወዝ · Salary income","ETB","income"],
          ["4100","የኢንቨስትመንት ገቢ · Investment income","ETB","income"],
          ["4200","ሌሎች የግል ገቢዎች · Other personal income","ETB","income"],
          ["5000","የቤተሰብ ወጪ · Household expenses","ETB","expense"],
          ["5100","ምግብ · Food","ETB","expense"],
          ["5200","መኖሪያ · Housing","ETB","expense"],
          ["5300","ጤና · Healthcare","ETB","expense"],
          ["5400","ትምህርት · Education","ETB","expense"],
          ["5900","ሌሎች የግል ወጪዎች · Other personal expenses","ETB","expense"],
          ["1020","የግል ኢንቨስትመንቶች · Investments","ETB","asset"],
          ["1030","ዲጂታል ቦርሳ · Digital wallet","ETB","asset"],
          ["2020","የቤት ብድር · Mortgage payable","ETB","liability"],
          ["4020","የኪራይና ዲቪደንድ ገቢ · Rental and dividend income","ETB","income"],
          ["5500","ትራንስፖርት · Transport","ETB","expense"]
        ];
        const businessDefaults: readonly [string,string,string,FinanceAccountType][] = [
          ["1000","ጥሬ ገንዘብ","ETB","asset"],
          ["1010","የባንክ ሂሳብ · Bank account","ETB","asset"],
          ["1100","የደንበኛ ተቀባይ ሂሳብ · Trade receivables","ETB","asset"],
          ["1200","የሸቀጦች ክምችት · Merchandise inventory","ETB","asset"],
          ["1500","ማሽነሪና መሳሪያ · Plant and equipment","ETB","asset"],
          ["2000","የአቅራቢ ተከፋይ ሂሳብ · Trade payables","ETB","liability"],
          ["2100","የንግድ ብድር · Business loans payable","ETB","liability"],
          ["3000","የባለቤቶች ካፒታል · Owners capital","ETB","equity"],
          ["3100","የተያዘ ትርፍ · Retained earnings","ETB","equity"],
          ["4000","የሽያጭ ገቢ · Sales revenue","ETB","income"],
          ["4100","የአገልግሎት ገቢ · Service revenue","ETB","income"],
          ["4200","ሌሎች የንግድ ገቢዎች · Other business income","ETB","income"],
          ["5000","የተሸጡ ዕቃዎች ዋጋ · Cost of goods sold","ETB","expense"],
          ["5100","የሰራተኛ ደመወዝ · Payroll expense","ETB","expense"],
          ["5200","የንግድ ቦታ ኪራይ · Business rent","ETB","expense"],
          ["5300","የንግድ መገልገያ ክፍያ · Utilities","ETB","expense"],
          ["5400","የሎጂስቲክስ ወጪ · Logistics","ETB","expense"],
          ["5900","ሌሎች የንግድ ወጪዎች · Other business expenses","ETB","expense"],
          ["1110","ጥሬ ዕቃ · Raw materials","ETB","asset"],
          ["1120","በሂደት ላይ ያለ ምርት · Work in progress","ETB","asset"],
          ["1130","የተጠናቀቀ ምርት · Finished goods","ETB","asset"],
          ["1140","ቅድመ ክፍያዎች · Prepaid expenses","ETB","asset"],
          ["1510","የንግድ ተሽከርካሪዎች · Business vehicles","ETB","asset"],
          ["2110","የተጨመረ እሴት ታክስ ተከፋይ · VAT payable","ETB","liability"],
          ["2120","ተቀናሽ ታክስ ተከፋይ · Withholding tax payable","ETB","liability"],
          ["2130","የደመወዝ ግብርና ተቀናሽ ተከፋይ · Payroll liabilities","ETB","liability"],
          ["2140","የደንበኛ ቅድመ ክፍያ · Customer advances","ETB","liability"],
          ["3200","ተጨማሪ የባለቤት ካፒታል · Additional owners capital","ETB","equity"],
          ["4300","የውጭ ሽያጭ ገቢ · Export sales","ETB","income"],
          ["5500","የገበያ ማስታወቂያ · Marketing","ETB","expense"],
          ["5600","የንብረት ዋጋ ቅነሳ · Depreciation","ETB","expense"],
          ["5700","የንግድ መድን · Business insurance","ETB","expense"],
          ["5800","የባንክና የክፍያ ክፍያዎች · Bank and payment fees","ETB","expense"]
        ];
        const defaults = entityId === "personal" ? personalDefaults : businessDefaults;
        for (const [defaultCode,name,defaultCurrency,type] of defaults) {
          // Never rewrite immutable account currency on a partially provisioned vault.
          // Add distinct currency-specific seed rows when the registered currency differs.
          const currency = entityProfile ? entityCurrency : defaultCurrency;
          const code = currency === defaultCurrency ? defaultCode : defaultCode + "-" + currency;
          const existingAccount=await connection.query<{id:string}>("SELECT id FROM accounts WHERE entity_id=? AND code=?", [entityId,code]);
          if(!existingAccount.length) await connection.run(
            "INSERT INTO accounts(id,entity_id,code,name,account_type,currency,is_active,created_at,description,normal_balance,is_posting) VALUES(?,?,?,?,?,?,1,?,'',?,1)",
            [ID(),entityId,code,name,type,currency,NOW(),(["liability","equity","income"].includes(type)?"credit":"debit")]
          );
          // Existing account identities and posted journal history are never rewritten.
        }
        // Migrations may run before first-time chart seeding. Ensure every
        // seeded posting account has its class/currency grouping parent without
        // changing any existing account ID, posted journal line or explicit parent.
        const groups: readonly [FinanceAccountType,string,string,"debit"|"credit"][] = [
          ["asset","ASSET","Assets","debit"],
          ["liability","LIABILITY","Liabilities","credit"],
          ["equity","EQUITY","Equity","credit"],
          ["income","INCOME","Income","credit"],
          ["expense","EXPENSE","Expenses","debit"]
        ];
        for(const [type,prefix,title,normalBalance] of groups){
          const currencies=await connection.query<{currency:string}>(
            "SELECT DISTINCT currency FROM accounts WHERE entity_id=? AND account_type=? AND is_posting=1 ORDER BY currency",
            [entityId,type]
          );
          for(const {currency} of currencies){
            const code=prefix+"-"+currency+"-GROUP";
            let group=await connection.query<{id:string}>(
              "SELECT id FROM accounts WHERE entity_id=? AND code=? LIMIT 1",[entityId,code]
            );
            if(!group.length){
              const id=ID();
              await connection.run(
                "INSERT INTO accounts(id,entity_id,code,name,account_type,currency,is_active,created_at,description,normal_balance,is_posting) VALUES(?,?,?,?,?,?,1,?,?,?,0)",
                [id,entityId,code,title+" · "+currency,type,currency,NOW(),"Top-level grouping account",normalBalance]
              );
              group=[{id}];
            }
            await connection.run(
              "UPDATE accounts SET parent_account_id=? WHERE entity_id=? AND account_type=? AND currency=? AND is_posting=1 AND parent_account_id IS NULL",
              [group[0]!.id,entityId,type,currency]
            );
          }
        }
      }
    });
  }

  async listAccounts(entityId: FinanceEntity): Promise<readonly FinanceAccount[]> {
    const rows=await this.db.query<FinanceAccount>(
      "SELECT id,entity_id AS entityId,code,name,account_type AS accountType,currency,is_active AS isActive,parent_account_id AS parentAccountId,description,normal_balance AS normalBalance,is_posting AS isPosting FROM accounts WHERE entity_id=? AND is_active=1 ORDER BY code",
      [entityId]
    );
    return rows.map(account=>({...account,isActive:Boolean(account.isActive),isPosting:Boolean(account.isPosting)}));
  }

  async listAccountBalances(entityId: FinanceEntity): Promise<readonly FinanceAccountBalance[]> {
    const rows = await this.db.query<{id:string;name:string;accountType:FinanceAccountType;currency:string;isActive:number;debitNetMinor:string}>(
      "WITH RECURSIVE account_tree(root_id,descendant_id) AS (SELECT id,id FROM accounts WHERE entity_id=? UNION ALL SELECT t.root_id,a.id FROM account_tree t JOIN accounts a ON a.parent_account_id=t.descendant_id AND a.entity_id=?), account_totals AS (SELECT t.root_id,SUM(CAST(j.debit_minor AS INTEGER)-CAST(j.credit_minor AS INTEGER)) AS debitNetMinor FROM account_tree t JOIN journal_lines j ON j.account_id=t.descendant_id AND j.entity_id=? JOIN journal_entries e ON e.id=j.journal_entry_id AND e.status='posted' GROUP BY t.root_id) SELECT a.id,a.name,a.account_type AS accountType,a.currency,a.is_active AS isActive,CAST(COALESCE(t.debitNetMinor,0) AS TEXT) AS debitNetMinor FROM accounts a LEFT JOIN account_totals t ON t.root_id=a.id WHERE a.entity_id=? ORDER BY a.code",
      [entityId,entityId,entityId,entityId]
    );
    return rows.map(row=>({accountId:row.id,name:row.name,accountType:row.accountType,currency:row.currency,balanceMinor:(["asset","expense"].includes(row.accountType)?BigInt(row.debitNetMinor):-BigInt(row.debitNetMinor)).toString(),isActive:Boolean(row.isActive)}));
  }

  async getFinancialSummary(entityId: FinanceEntity): Promise<readonly FinancialSummary[]> {
    const rows = await this.db.query<{currency:string;accountType:FinanceAccountType;debitNetMinor:string}>(
      "SELECT a.currency,a.account_type AS accountType,CAST(COALESCE(SUM(CAST(j.debit_minor AS INTEGER)-CAST(j.credit_minor AS INTEGER)),0) AS TEXT) AS debitNetMinor FROM accounts a LEFT JOIN journal_lines j ON j.account_id=a.id AND j.entity_id=a.entity_id AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.id=j.journal_entry_id AND e.status='posted') WHERE a.entity_id=? GROUP BY a.currency,a.account_type",
      [entityId]
    );
    const totals=new Map<string,{assets:bigint;liabilities:bigint}>();
    for(const row of rows){
      const value=totals.get(row.currency)??{assets:0n,liabilities:0n};
      const debitNet=BigInt(row.debitNetMinor);
      if(row.accountType==="asset")value.assets+=debitNet;
      if(row.accountType==="liability")value.liabilities-=debitNet;
      totals.set(row.currency,value);
    }
    return [...totals.entries()].map(([currency,value])=>({currency,assetsMinor:value.assets.toString(),liabilitiesMinor:value.liabilities.toString(),netWorthMinor:(value.assets-value.liabilities).toString()}));
  }

  async createAccount(input: { entityId: FinanceEntity; name: string; accountType: FinanceAccountType; currency?: string; parentAccountId?: string | null; description?: string; normalBalance?: "debit" | "credit"; isPosting?: boolean }): Promise<FinanceAccount> {
    const name=input.name.trim(); if(name.length<2||name.length>80)throw new Error("Account name must contain 2–80 characters.");
    const currency=currencyCode(input.currency??"ETB"), types:readonly string[]=["asset","liability","equity","income","expense"];
    if(!types.includes(input.accountType))throw new Error("Unsupported account type.");
    const parentId=input.parentAccountId?.trim()||null, posting=input.isPosting??true;
    if(parentId){const p=(await this.db.query<{account_type:string;is_posting:number;currency:string}>("SELECT account_type,is_posting,currency FROM accounts WHERE id=? AND entity_id=? AND is_active=1",[parentId,input.entityId]))[0];if(!p)throw new Error("Parent account must be active and belong to this workspace.");if(p.account_type!==input.accountType)throw new Error("Parent and child accounts must use the same account type.");if(p.currency!==currency)throw new Error("Parent and child accounts must use the same currency.");if(p.is_posting)throw new Error("A posting account cannot contain child accounts.");}
    if(!posting){const activity=await this.db.query<{id:string}>("SELECT id FROM journal_lines WHERE account_id=? AND entity_id=? LIMIT 1",[parentId??"",input.entityId]);if(activity.length)throw new Error("An account with posted activity cannot become a grouping account.");}
    const base:Record<FinanceAccountType,number>={asset:1000,liability:2000,equity:3000,income:4000,expense:5000};
    const max=await this.db.query<{maximum:string|number|null}>("SELECT MAX(CAST(code AS INTEGER)) AS maximum FROM accounts WHERE entity_id=? AND account_type=?",[input.entityId,input.accountType]);
    const code=String(Math.max(base[input.accountType],Number(max[0]?.maximum??base[input.accountType]-1)+1));
    const account:FinanceAccount={id:ID(),entityId:input.entityId,code,name,accountType:input.accountType,currency,isActive:true,parentAccountId:parentId,description:(input.description??"").trim().slice(0,500),normalBalance:input.normalBalance??(["asset","expense"].includes(input.accountType)?"debit":"credit"),isPosting:posting};
    await this.db.run("INSERT INTO accounts(id,entity_id,code,name,account_type,currency,is_active,created_at,parent_account_id,description,normal_balance,is_posting) VALUES(?,?,?,?,?,?,1,?,?,?,?,?)",[account.id,account.entityId,account.code,account.name,account.accountType,account.currency,NOW(),parentId,account.description,account.normalBalance,posting?1:0]);
    return account;
  }

  async updateAccount(entityId:FinanceEntity,accountId:string,input:{name:string;code:string;description?:string;parentAccountId?:string|null;isPosting?:boolean;normalBalance?:"debit"|"credit"}):Promise<FinanceAccount>{
    const current=(await this.db.query<any>("SELECT id,entity_id AS entityId,code,name,account_type AS accountType,currency,is_active AS isActive,parent_account_id AS parentAccountId,description,normal_balance AS normalBalance,is_posting AS isPosting FROM accounts WHERE id=? AND entity_id=?",[accountId,entityId]))[0] as FinanceAccount|undefined;
    if(!current)throw new Error("Account was not found in this workspace.");
    const name=input.name.trim(),code=input.code.trim(),description=(input.description??current.description).trim();
    if(name.length<2||name.length>80)throw new Error("Account name must contain 2–80 characters.");
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{1,19}$/.test(code))throw new Error("Account code must be 2–20 letters, numbers, dots, underscores or hyphens.");
    if(description.length>500)throw new Error("Account description cannot exceed 500 characters.");
    const parentId=input.parentAccountId===undefined?current.parentAccountId:(input.parentAccountId?.trim()||null);
    if(parentId===accountId)throw new Error("An account cannot be its own parent.");
    if(parentId){const p=(await this.db.query<{account_type:string;is_posting:number;currency:string}>("SELECT account_type,is_posting,currency FROM accounts WHERE id=? AND entity_id=? AND is_active=1",[parentId,entityId]))[0];if(!p)throw new Error("Parent account must be active and belong to this workspace.");if(p.account_type!==current.accountType)throw new Error("Parent and child accounts must use the same account type.");if(p.currency!==current.currency)throw new Error("Parent and child accounts must use the same currency.");
      const cycle=await this.db.query<{id:string}>("WITH RECURSIVE ancestors(id,parent_account_id) AS (SELECT id,parent_account_id FROM accounts WHERE id=? AND entity_id=? UNION ALL SELECT a.id,a.parent_account_id FROM accounts a JOIN ancestors x ON a.id=x.parent_account_id WHERE a.entity_id=?) SELECT id FROM ancestors WHERE id=? LIMIT 1",[parentId,entityId,entityId,accountId]);if(cycle.length)throw new Error("Parent change would create a circular account hierarchy.");if(p.is_posting)throw new Error("A posting account cannot contain child accounts.");}
    const posting=input.isPosting??current.isPosting;
    if(posting){const children=await this.db.query<{id:string}>("SELECT id FROM accounts WHERE parent_account_id=? AND entity_id=? LIMIT 1",[accountId,entityId]);if(children.length)throw new Error("An account with child accounts cannot become a posting account.");}
    else {const activity=await this.db.query<{id:string}>("SELECT id FROM journal_lines WHERE account_id=? AND entity_id=? LIMIT 1",[accountId,entityId]);if(activity.length)throw new Error("An account with posted activity cannot become a grouping account.");}
    const duplicate=await this.db.query<{id:string}>("SELECT id FROM accounts WHERE entity_id=? AND code=? AND id<>? LIMIT 1",[entityId,code,accountId]);if(duplicate.length)throw new Error("That account code is already used in this workspace.");
    const normal=input.normalBalance??current.normalBalance;if(normal!=="debit"&&normal!=="credit")throw new Error("Normal balance must be debit or credit.");
    await this.db.run("UPDATE accounts SET code=?,name=?,description=?,parent_account_id=?,normal_balance=?,is_posting=? WHERE id=? AND entity_id=?",[code,name,description,parentId,normal,posting?1:0,accountId,entityId]);
    return {...current,code,name,description,parentAccountId:parentId,normalBalance:normal,isPosting:posting};
  }

  async listAccountActivity(entityId:FinanceEntity,accountId:string):Promise<readonly {id:string;effectiveDate:string;debitMinor:string;creditMinor:string;currency:string;memo:string|null}[]>{
    const exists=await this.db.query<{id:string}>("SELECT id FROM accounts WHERE id=? AND entity_id=?",[accountId,entityId]);if(!exists.length)throw new Error("Account was not found in this workspace.");
    return this.db.query("SELECT e.id,e.effective_date AS effectiveDate,CAST(l.debit_minor AS TEXT) AS debitMinor,CAST(l.credit_minor AS TEXT) AS creditMinor,l.currency,l.memo FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id WHERE l.account_id=? AND l.entity_id=? AND e.status='posted' ORDER BY e.effective_date DESC,e.recorded_at DESC LIMIT 100",[accountId,entityId]);
  }
  private async ensureCategoryAccount(entityId:FinanceEntity,accountType:"income"|"expense",currency:string,category:string):Promise<string> {
    return this.db.transaction(async connection=>{
      const existing=await connection.query<{id:string}>("SELECT id FROM accounts WHERE entity_id=? AND account_type=? AND currency=? AND name=? AND is_active=1 ORDER BY code LIMIT 1",[entityId,accountType,currency,category]);
      if(existing[0])return existing[0].id;
      const base=accountType==="income"?4000:5000;
      const rows=await connection.query<{maximum:string|number|null}>("SELECT MAX(CAST(code AS INTEGER)) AS maximum FROM accounts WHERE entity_id=? AND account_type=?",[entityId,accountType]);
      const code=String(Math.max(base,Number(rows[0]?.maximum??base-1)+1));
      const id=ID();
      await connection.run("INSERT INTO accounts(id,entity_id,code,name,account_type,currency,is_active,created_at) VALUES(?,?,?,?,?,?,1,?)",[id,entityId,code,category,accountType,currency,NOW()]);
      return id;
    });
  }

  /** Deactivate an account without deleting or rewriting its posted ledger history. */
  async deactivateAccount(entityId: FinanceEntity, accountId: string): Promise<boolean> {
    const children=await this.db.query<{id:string}>("SELECT id FROM accounts WHERE entity_id=? AND parent_account_id=? AND is_active=1 LIMIT 1",[entityId,accountId]);
    if(children.length)throw new Error("An account with active child accounts cannot be deactivated.");
    const result = await this.db.run(
      "UPDATE accounts SET is_active=0 WHERE id=? AND entity_id=? AND is_active=1",
      [accountId, entityId]
    );
    return result.changes === 1;
  }

  /**
   * The caller supplies one stable key per user submission. The normalized
   * command is committed to the encrypted local database before ledger posting.
   * Replays load the original immutable payload and therefore retain the same
   * journal ID, timestamp, and content hash across process restarts.
   */
  async recordTransaction(input: {
    entityId: FinanceEntity; type: "income" | "expense" | "transfer"; amount: string; currency?: string;
    accountId: string; targetAccountId?: string; category: string; note?: string; effectiveDate?: string; calendarSystem?: CalendarSystem; idempotencyKey: string;
  }): Promise<PostedJournalEntry> {
    const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
    const currency = currencyCode(input.currency ?? "ETB");
    const amount = parseDecimalAmount(input.amount, currency);
    if (amount.minorUnits <= 0n) throw new Error("Transaction amount must be greater than zero.");
    const category = input.category.trim().slice(0, 60);
    const note = (input.note ?? "").trim().slice(0, 120);
    if (!category) throw new Error("Transaction category is required.");
    const intent: TransactionIntent = {
      entityId: input.entityId, type: input.type, amountMinor: amount.minorUnits.toString(),
      currency, accountId: input.accountId,
      ...(input.type === "transfer" && input.targetAccountId ? { targetAccountId: input.targetAccountId } : {}),
      category, note, effectiveDate: validateEffectiveDate(input.effectiveDate ?? NOW().slice(0, 10)), ...(input.calendarSystem ? { calendarSystem: input.calendarSystem } : {})
    };
    const payloadHash = await sha256Hex(JSON.stringify(intent));
    let command = (await this.db.query<FinanceCommandRow>(
      "SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",
      [idempotencyKey]
    ))[0];

    if (!command) {
      const accountRows = await this.db.query<{ id: string; account_type: string; currency: string }>(
        "SELECT id,account_type,currency FROM accounts WHERE id=? AND entity_id=? AND is_active=1 AND is_posting=1",
        [intent.accountId, intent.entityId]
      );
      const cash = accountRows[0];
      if (!cash || cash.account_type !== "asset" || cash.currency !== currency) {
        throw new Error("Choose an active asset account in the selected workspace and currency.");
      }
      let counterpartRows: readonly { id: string }[];
      if (intent.type === "transfer") {
        const targetId = intent.targetAccountId?.trim();
        if (!targetId || targetId === intent.accountId) throw new Error("A different destination asset account is required for transfers.");
        const targetRows = await this.db.query<{ id: string; account_type: string; currency: string }>(
          "SELECT id,account_type,currency FROM accounts WHERE id=? AND entity_id=? AND is_active=1",
          [targetId, intent.entityId]
        );
        const target = targetRows[0];
        if (!target || target.account_type !== "asset" || target.currency !== currency) {
          throw new Error("Choose an active destination asset account in the same workspace and currency.");
        }
        counterpartRows = [{ id: target.id }];
      } else {
        const counterpartType = intent.type === "income" ? "income" : "expense";
        counterpartRows = [{ id: await this.ensureCategoryAccount(intent.entityId,counterpartType,currency,intent.category) }];
      }
      const counterpart = counterpartRows[0];
      if (!counterpart) throw new Error("The transaction counterpart account is unavailable.");
      const now = NOW();
      const candidate: StoredTransactionCommand = {
        version: 1, intent, journalEntryId: ID(), recordedAt: now,
        counterpartAccountId: counterpart.id
      };
      const payloadJson = JSON.stringify(candidate);
      const commandId = ID();
      try {
        command = await this.db.transaction(async connection => {
          const raced = (await connection.query<FinanceCommandRow>(
            "SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",
            [idempotencyKey]
          ))[0];
          if (raced) return raced;
          await connection.run(
            "INSERT INTO finance_commands(command_id,entity_id,idempotency_key,command_type,payload_json,payload_hash,status,journal_entry_id,created_at,updated_at,last_error_code) VALUES(?,?,?,'transaction.record',?,?,'pending',NULL,?,?,NULL)",
            [commandId, intent.entityId, idempotencyKey, payloadJson, payloadHash, now, now]
          );
          return {
            command_id: commandId, entity_id: intent.entityId, idempotency_key: idempotencyKey,
            payload_json: payloadJson, payload_hash: payloadHash, status: "pending", journal_entry_id: null
          };
        });
      } catch (error) {
        const raced = (await this.db.query<FinanceCommandRow>(
          "SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",
          [idempotencyKey]
        ))[0];
        if (!raced) throw error;
        command = raced;
      }
    }

    if (command.entity_id !== intent.entityId || command.payload_hash !== payloadHash) {
      throw new Error("Idempotency key was already used for a different transaction payload.");
    }
    if (command.status === "rejected") throw new Error("This transaction command was rejected and cannot be replayed.");
    return this.processStoredCommand(command);
  }

  /**
   * Replays durable pending commands after an app/process restart. A crash after
   * journal commit but before command receipt update is safe: ledger idempotency
   * returns the already-posted journal and the receipt is repaired.
   */
  async recoverPendingTransactions(): Promise<{ processed: number; failed: number }> {
    const pending = await this.db.query<FinanceCommandRow>(
      "SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE status='pending' ORDER BY created_at,command_id"
    );
    let processed = 0;
    let failed = 0;
    for (const command of pending) {
      try {
        await this.processStoredCommand(command);
        processed++;
      } catch (error) {
        if (error instanceof FinanceCommandPendingApprovalError) {
          await this.db.run(
            "UPDATE finance_commands SET last_error_code='AWAITING_APPROVAL',updated_at=? WHERE command_id=? AND status='pending'",
            [NOW(), command.command_id]
          );
          continue;
        }
        failed++;
        await this.db.run(
          "UPDATE finance_commands SET last_error_code='RECOVERY_RETRY_REQUIRED',updated_at=? WHERE command_id=? AND status='pending'",
          [NOW(), command.command_id]
        );
      }
    }
    return { processed, failed };
  }

  private ledgerRepository(allowInactiveAccounts=false): LedgerRepository {
    return {
      transaction: work => this.db.transaction(async connection => work({
        findPostedByIdempotencyKey: async (entityId,key) => {
          const rows=await connection.query<any>("SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE entity_id=? AND idempotency_key=? AND status='posted'",[entityId,key]);
          return rows[0]?this.readPosted(connection,rows[0]):null;
        },
        findPostedById: async id => {
          const rows=await connection.query<any>("SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE id=? AND status='posted'",[id]);
          return rows[0]?this.readPosted(connection,rows[0]):null;
        },
        assertAccountsBelongToEntity: async (entityId,lines) => {
          for(const line of lines){
            const rows=await connection.query<{id:string}>("SELECT id FROM accounts WHERE id=? AND entity_id=? AND currency=? AND is_posting=1"+(allowInactiveAccounts?"":" AND is_active=1"),[line.accountId,entityId,line.currency]);
            if(!rows.length)throw new Error("Account is missing or outside this workspace.");
          }
        },
        persistFinanceCommandReceipt: async receipt => {
          const updated = await connection.run("UPDATE finance_commands SET status='posted',journal_entry_id=?,updated_at=?,last_error_code=NULL WHERE command_id=? AND entity_id=? AND idempotency_key=? AND payload_hash=? AND status='pending'",
            [receipt.journalEntryId, receipt.updatedAt, receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.payloadHash]);
          if (updated.changes === 1) return;
          const existing = await connection.query<{status:string;journal_entry_id:string|null;entity_id:string;idempotency_key:string;payload_hash:string}>(
            "SELECT status,journal_entry_id,entity_id,idempotency_key,payload_hash FROM finance_commands WHERE command_id=?", [receipt.commandId]);
          if (existing[0]) {
            const row = existing[0];
            if (row.status === "posted" && row.journal_entry_id === receipt.journalEntryId && row.entity_id === receipt.entityId && row.idempotency_key === receipt.idempotencyKey && row.payload_hash === receipt.payloadHash) return;
            throw new Error("Finance command receipt conflicts with the atomic journal posting.");
          }
          await connection.run("INSERT INTO finance_commands(command_id,entity_id,idempotency_key,command_type,payload_json,payload_hash,status,journal_entry_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'posted',?,?,?)",
            [receipt.commandId, receipt.entityId, receipt.idempotencyKey, receipt.commandType, receipt.payloadJson, receipt.payloadHash, receipt.journalEntryId, receipt.createdAt, receipt.updatedAt]);
        },
        appendAccountingAuditEvent: async event => {
          const inserted = await connection.run("INSERT OR IGNORE INTO accounting_audit_events(event_id,entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json) VALUES(?,?,?,?,?,?,?)",
            [event.eventId, event.entityId, event.aggregateId, event.eventType, event.actorId, event.occurredAt, event.metadataJson]);
          if (inserted.changes === 1) return;
          const existing = await connection.query<{entity_id:string;aggregate_id:string;event_type:string;actor_id:string;occurred_at:string;metadata_json:string}>(
            "SELECT entity_id,aggregate_id,event_type,actor_id,occurred_at,metadata_json FROM accounting_audit_events WHERE event_id=?", [event.eventId]);
          const row = existing[0];
          if (!row || row.entity_id !== event.entityId || row.aggregate_id !== event.aggregateId || row.event_type !== event.eventType || row.actor_id !== event.actorId || row.occurred_at !== event.occurredAt || row.metadata_json !== event.metadataJson) {
            throw new Error("Accounting audit event ID reused with different event content.");
          }
        },
        enqueueOutboxCommand: async command => {
          const payload = JSON.stringify(command.payload);
          const existing = await connection.query<{command_id:string;aggregate_id:string;aggregate_version:number;command_type:string;payload_json:string}>(
            "SELECT command_id,aggregate_id,aggregate_version,command_type,payload_json FROM sync_outbox WHERE idempotency_key=?", [command.idempotencyKey]);
          if (existing[0]) {
            const row = existing[0];
            if (row.command_id !== command.commandId || row.aggregate_id !== command.aggregateId || row.aggregate_version !== command.aggregateVersion || row.command_type !== command.commandType || row.payload_json !== payload) {
              throw new Error("Outbox idempotency key reused with a different command payload.");
            }
            return "duplicate" as const;
          }
          await connection.run("INSERT INTO sync_outbox(command_id,idempotency_key,aggregate_id,aggregate_version,command_type,payload_json,created_at,status,attempts) VALUES(?,?,?,?,?,?,?,?,?)",
            [command.commandId, command.idempotencyKey, command.aggregateId, command.aggregateVersion, command.commandType, payload, command.createdAt, command.status, command.attempts]);
          return "inserted" as const;
        },
        insertPostedEntry: async posted => {
          await connection.run("INSERT INTO journal_entries(id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,reverses_entry_id,status,posted_at,content_hash) VALUES(?,?,?,?,?,?,?,?,?,'draft',NULL,NULL)",
            [posted.id,posted.entityId,posted.idempotencyKey,posted.effectiveDate,posted.recordedAt,posted.calendarSystem,posted.calendarAlgorithmVersion,posted.sourceReference,posted.reversesEntryId??null]);
          for(const [index,line] of posted.lines.entries()){
            await connection.run("INSERT INTO journal_lines(id,journal_entry_id,entity_id,account_id,currency,debit_minor,credit_minor,memo) VALUES(?,?,?,?,?,?,?,?)",
              [posted.id+":"+index,posted.id,posted.entityId,line.accountId,line.currency,line.debitMinor,line.creditMinor,line.memo??null]);
          }
          const updated=await connection.run("UPDATE journal_entries SET status='posted',posted_at=?,content_hash=? WHERE id=? AND status='draft'",[posted.postedAt,posted.contentHash,posted.id]);
          if(updated.changes!==1)throw new Error("Journal posting did not commit exactly one entry.");
        }
      }))
    };
  }

  /** Correct a posted record by adding an immutable, balanced reversal. */
  async reverseTransaction(entityId:FinanceEntity,entryId:string,effectiveDate:string,idempotencyKey:string):Promise<PostedJournalEntry>{
    const key=validateIdempotencyKey(idempotencyKey),date=validateEffectiveDate(effectiveDate);
    const existingCommand=(await this.db.query<FinanceCommandRow>(
      "SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",[key]
    ))[0];
    if(existingCommand){
      const stored=JSON.parse(existingCommand.payload_json) as StoredReversalCommand;
      if(existingCommand.entity_id!==entityId||stored.kind!=="reversal"||stored.originalEntryId!==entryId)
        throw new Error("This idempotency key is already bound to a different finance command.");
      if(existingCommand.status==="rejected")throw new Error("This correction reversal command was rejected.");
      return this.processStoredCommand(existingCommand);
    }
    const rows=await this.db.query<any>("SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE id=? AND entity_id=? AND status='posted'",[entryId,entityId]);
    if(!rows[0])throw new Error("The selected posted transaction was not found in this workspace.");
    const original=await this.readPosted(this.db,rows[0]);
    const prior=await this.db.query<{id:string}>("SELECT id FROM journal_entries WHERE reverses_entry_id=? AND status='posted' LIMIT 1",[entryId]);
    if(prior.length)throw new Error("This transaction already has a posted correction reversal.");
    try{
      const meta=JSON.parse(original.sourceReference.slice("MYFIN_UI:".length)) as {type:string};
      if(meta.type!=="income"&&meta.type!=="expense"&&meta.type!=="transfer")throw new Error("Unsupported transaction type.");
    }catch{throw new Error("Only MYFIN app transactions can be corrected here.");}
    const digest=await sha256Hex(entityId+":"+entryId+":"+key);
    const now=NOW();
    const candidate:StoredReversalCommand={
      version:1,kind:"reversal",entityId,originalEntryId:entryId,
      entry:{
        id:"reversal_"+digest.slice(0,48),effectiveDate:date,recordedAt:now,
        calendarSystem:original.calendarSystem,calendarAlgorithmVersion:original.calendarAlgorithmVersion,
        sourceReference:"MYFIN_UI:"+JSON.stringify({type:"reversal",category:"Correction reversal",note:"Reversal of "+entryId}),
        lines:original.lines.map(line=>({accountId:line.accountId,currency:line.currency,debitMinor:line.creditMinor.toString(),creditMinor:line.debitMinor.toString(),memo:"Correction reversal"}))
      }
    };
    const payloadJson=JSON.stringify(candidate),payloadHash=await sha256Hex(payloadJson),commandId=ID();
    let command:FinanceCommandRow;
    try{
      command=await this.db.transaction(async connection=>{
        const raced=(await connection.query<FinanceCommandRow>("SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",[key]))[0];
        if(raced)return raced;
        await connection.run("INSERT INTO finance_commands(command_id,entity_id,idempotency_key,command_type,payload_json,payload_hash,status,journal_entry_id,created_at,updated_at,last_error_code) VALUES(?,?,?,'transaction.reverse',?,?,'pending',NULL,?,?,NULL)",[commandId,entityId,key,payloadJson,payloadHash,now,now]);
        return {command_id:commandId,entity_id:entityId,idempotency_key:key,payload_json:payloadJson,payload_hash:payloadHash,status:"pending",journal_entry_id:null};
      });
    }catch(error){
      const raced=(await this.db.query<FinanceCommandRow>("SELECT command_id,entity_id,idempotency_key,payload_json,payload_hash,status,journal_entry_id FROM finance_commands WHERE idempotency_key=?",[key]))[0];
      if(!raced)throw error;
      command=raced;
    }
    const stored=JSON.parse(command.payload_json) as StoredReversalCommand;
    if(command.entity_id!==entityId||stored.kind!=="reversal"||stored.originalEntryId!==entryId||command.payload_hash!==await sha256Hex(command.payload_json))
      throw new Error("Correction reversal idempotency key conflicts with a different command.");
    return this.processStoredCommand(command);
  }

  private async processStoredCommand(command: FinanceCommandRow): Promise<PostedJournalEntry> {
    const payload=JSON.parse(command.payload_json) as StoredTransactionCommand|StoredReversalCommand;
    let entityId:FinanceEntity,entry:JournalEntryInput;
    if("kind" in payload&&payload.kind==="reversal"){
      if(payload.version!==1||payload.entityId!==command.entity_id||await sha256Hex(command.payload_json)!==command.payload_hash)
        throw new Error("Stored correction reversal command failed its integrity check.");
      entityId=payload.entityId;
      entry={
        id:payload.entry.id,entityId,idempotencyKey:command.idempotency_key,
        effectiveDate:payload.entry.effectiveDate,recordedAt:payload.entry.recordedAt,
        calendarSystem:payload.entry.calendarSystem,calendarAlgorithmVersion:payload.entry.calendarAlgorithmVersion,
        sourceReference:payload.entry.sourceReference,reversesEntryId:payload.originalEntryId,
        lines:payload.entry.lines.map(line=>({accountId:line.accountId,currency:currencyCode(line.currency),debitMinor:BigInt(line.debitMinor),creditMinor:BigInt(line.creditMinor),...(line.memo?{memo:line.memo}:{})}))
      };
    }else{
      const transactionPayload=payload as StoredTransactionCommand;
      if(transactionPayload.version!==1||transactionPayload.intent.entityId!==command.entity_id||await sha256Hex(JSON.stringify(transactionPayload.intent))!==command.payload_hash)
        throw new Error("Stored transaction command failed its integrity check.");
      const {intent}=transactionPayload;
      entityId=intent.entityId;
      entry={
        id:transactionPayload.journalEntryId,entityId:intent.entityId,idempotencyKey:command.idempotency_key,
        effectiveDate:intent.effectiveDate,recordedAt:transactionPayload.recordedAt,
        calendarSystem:intent.calendarSystem??"GREGORIAN",calendarAlgorithmVersion:intent.calendarSystem==="ETHIOPIAN"?"ec-jdn-beyene-kudlek-1":"gc-iso-1",
        sourceReference:"MYFIN_UI:"+JSON.stringify({type:intent.type,category:intent.category,note:intent.note}),
        lines:intent.type==="income"?[
          {accountId:intent.accountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:BigInt(intent.amountMinor),creditMinor:0n,memo:intent.category},
          {accountId:transactionPayload.counterpartAccountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:0n,creditMinor:BigInt(intent.amountMinor),...(intent.note?{memo:intent.note}:{})}
        ]:intent.type==="expense"?[
          {accountId:transactionPayload.counterpartAccountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:BigInt(intent.amountMinor),creditMinor:0n,memo:intent.category},
          {accountId:intent.accountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:0n,creditMinor:BigInt(intent.amountMinor),...(intent.note?{memo:intent.note}:{})}
        ]:[
          {accountId:transactionPayload.counterpartAccountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:BigInt(intent.amountMinor),creditMinor:0n,memo:intent.category},
          {accountId:intent.accountId,currency:intent.currency as JournalEntryInput["lines"][number]["currency"],debitMinor:0n,creditMinor:BigInt(intent.amountMinor),...(intent.note?{memo:intent.note}:{})}
        ]
      };
    }
    const currency=currencyCode(entry.lines[0]?.currency??"");
    if(entry.lines.some(line=>line.currency!==currency))throw new Error("A legacy finance journal cannot mix transaction currencies without explicit FX conversion.");
    const context=await this.accountingRepository.transaction(async unit=>{
      const mapping=await unit.findLegacyEntityBookMapping(entityId);
      if(!mapping)throw new Error("Legacy finance entity has no explicitly verified accounting book mapping; posting is blocked.");
      const baseCurrency=await unit.findLegacyEntityBaseCurrency(entityId);
      if(!baseCurrency||baseCurrency!==currency)throw new Error("Legacy finance posting requires a persisted FX snapshot when transaction currency differs from the entity base currency.");
      const policy=await unit.findEffectiveCurrencyPolicy(currency,entry.effectiveDate);
      if(!policy)throw new Error("No effective persisted currency precision policy exists for "+currency+"; posting is blocked.");
      return {scope:mapping.scope,policy};
    });
    const amount=(minorUnits:bigint)=>({currency,currencyPolicyVersion:context.policy.version,scale:context.policy.scale,minorUnits:minorUnits.toString()});
    const accountingCommand:AccountingJournalCommand={
      schemaVersion:1,commandId:command.command_id,idempotencyKey:command.idempotency_key,scope:context.scope,
      effectiveDate:entry.effectiveDate,recordedAt:entry.recordedAt,
      calendarInput:{system:entry.calendarSystem==="ETHIOPIAN"?"ETHIOPIAN":"GREGORIAN",algorithmVersion:entry.calendarAlgorithmVersion},
      source:{module:"finance",recordType:entry.reversesEntryId?"transaction_reversal":"transaction",recordId:entry.id},
      actorId:"system:local-finance-service",...(entry.reversesEntryId?{reversalOfJournalId:entry.reversesEntryId}:{}),
      lines:entry.lines.map(line=>({accountId:line.accountId,transactionDebit:amount(line.debitMinor),transactionCredit:amount(line.creditMinor),functionalDebit:amount(line.debitMinor),functionalCredit:amount(line.creditMinor),dimensions:{},...(line.memo?{memo:line.memo}:{})}))
    };
    const postedAt=NOW(),contentHash=await journalEntryContentHash(entry);
    const legacyPosting:LegacyFinancePosting={
      legacyEntityId:entityId,
      journal:{id:entry.id,entityId:entry.entityId,idempotencyKey:entry.idempotencyKey,effectiveDate:entry.effectiveDate,recordedAt:entry.recordedAt,calendarSystem:entry.calendarSystem,calendarAlgorithmVersion:entry.calendarAlgorithmVersion,sourceReference:entry.sourceReference,postedAt,contentHash,...(entry.reversesEntryId?{reversesEntryId:entry.reversesEntryId}:{}),lines:entry.lines.map(line=>({accountId:line.accountId,currency:line.currency,debitMinor:line.debitMinor.toString(),creditMinor:line.creditMinor.toString(),...(line.memo?{memo:line.memo}:{})}))},
      command:{commandId:command.command_id,entityId:command.entity_id,idempotencyKey:command.idempotency_key,payloadHash:command.payload_hash,journalEntryId:entry.id,updatedAt:postedAt}
    };
    const result=await postAccountingJournalCommand(this.accountingRepository,accountingCommand,()=>postedAt,{legacyEntityId:entityId,legacyFinancePosting:legacyPosting});
    if(result.status==="pending_approval"){
      await this.db.run("UPDATE finance_commands SET last_error_code='AWAITING_APPROVAL',updated_at=? WHERE command_id=? AND status='pending'",[postedAt,command.command_id]);
      throw new FinanceCommandPendingApprovalError(command.command_id);
    }
    const rows=await this.db.query<any>("SELECT id,entity_id,idempotency_key,effective_date,recorded_at,calendar_system,calendar_algorithm_version,source_reference,posted_at,content_hash,reverses_entry_id FROM journal_entries WHERE id=? AND entity_id=? AND status='posted'",[entry.id,entityId]);
    if(!rows[0])throw new Error("Accounting command posted without its corresponding legacy finance journal.");
    return this.readPosted(this.db,rows[0]);
  }

  async listTransactions(entityId: FinanceEntity): Promise<readonly FinanceTransaction[]> {
    const rows = await this.db.query<any>(
      "SELECT id,entity_id,effective_date,recorded_at,source_reference FROM journal_entries WHERE entity_id=? AND status='posted' ORDER BY effective_date DESC,recorded_at DESC",
      [entityId]
    );
    const output: FinanceTransaction[] = [];
    const reversedRows=await this.db.query<{reverses_entry_id:string}>("SELECT reverses_entry_id FROM journal_entries WHERE entity_id=? AND status='posted' AND reverses_entry_id IS NOT NULL",[entityId]);
    const reversedIds=new Set(reversedRows.map(row=>row.reverses_entry_id));
    for (const row of rows) {
      if (!String(row.source_reference).startsWith("MYFIN_UI:")) continue;
      const metadata = JSON.parse(String(row.source_reference).slice(9)) as { type: "income"|"expense"|"transfer"; category: string; note: string };
      const lines = await this.db.query<any>("SELECT account_id,currency,debit_minor,credit_minor FROM journal_lines WHERE journal_entry_id=? ORDER BY id", [row.id]);
      const cashLine = lines.find((line:any) => (metadata.type === "income" ? Number(line.debit_minor) > 0 : Number(line.credit_minor) > 0));
      const amountLine = lines.find((line:any) => Number(line.debit_minor) > 0 || Number(line.credit_minor) > 0);
      output.push({ id: row.id, entityId, type: metadata.type, amountMinor: String(amountLine?.debit_minor ?? amountLine?.credit_minor ?? "0"),
        currency: String(amountLine?.currency ?? "ETB"), effectiveDate: row.effective_date, recordedAt: row.recorded_at,
        accountId: String(cashLine?.account_id ?? ""), category: metadata.category, note: metadata.note, isReversed:reversedIds.has(String(row.id)) });
    }
    return output;
  }

  private async readPosted(db: AsyncSqliteDatabase, row: any): Promise<PostedJournalEntry> {
    const lines = await db.query<any>("SELECT account_id,currency,CAST(debit_minor AS TEXT) AS debit_minor,CAST(credit_minor AS TEXT) AS credit_minor,memo FROM journal_lines WHERE journal_entry_id=? ORDER BY id", [row.id]);
    return { id:row.id,entityId:row.entity_id,idempotencyKey:row.idempotency_key,effectiveDate:row.effective_date,
      recordedAt:row.recorded_at,calendarSystem:row.calendar_system,calendarAlgorithmVersion:row.calendar_algorithm_version,
      sourceReference:row.source_reference, ...(row.reverses_entry_id ? {reversesEntryId:row.reverses_entry_id} : {}),
      lines:lines.map((line:any)=>({accountId:line.account_id,currency:currencyCode(line.currency),debitMinor:BigInt(line.debit_minor),creditMinor:BigInt(line.credit_minor),...(line.memo?{memo:line.memo}:{})})),
      status:"posted",postedAt:row.posted_at,contentHash:row.content_hash };
  }
}
