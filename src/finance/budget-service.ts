import type { AsyncSqliteDatabase } from "../storage/capacitor.js";
import { currencyCode, parseDecimalAmount } from "../domain/money.js";
import type { FinanceEntity } from "./finance-service.js";
export interface FinanceBudget {
  readonly id: string; readonly entityId: string; readonly name: string; readonly category: string;
  readonly currency: string; readonly amountMinor: string; readonly periodStart: string; readonly periodEnd: string;
}
export interface SavingsGoal {
  readonly id: string; readonly entityId: string; readonly name: string; readonly currency: string;
  readonly targetMinor: string; readonly savedMinor: string; readonly targetDate: string | null; readonly status: "active" | "completed" | "paused";
}
const id = () => globalThis.crypto.randomUUID();
const now = () => new Date().toISOString();
function dateOnly(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value + "T00:00:00Z")) ||
      new Date(value + "T00:00:00Z").toISOString().slice(0,10) !== value) throw new Error("A valid ISO date is required.");
  return value;
}
export class BudgetService {
  constructor(private readonly db: AsyncSqliteDatabase) {}
  async createBudget(input: { entityId: FinanceEntity; name: string; category: string; amount: string; currency?: string; periodStart: string; periodEnd: string }): Promise<FinanceBudget> {
    const name=input.name.trim(), category=input.category.trim();
    if(name.length<2||name.length>80||category.length<1||category.length>60)throw new Error("Budget name or category is invalid.");
    const currency=currencyCode(input.currency??"ETB"), amount=parseDecimalAmount(input.amount,currency);
    const periodStart=dateOnly(input.periodStart), periodEnd=dateOnly(input.periodEnd);
    if(periodEnd<periodStart)throw new Error("Budget period end must not precede its start.");
    const item:FinanceBudget={id:id(),entityId:input.entityId,name,category,currency,amountMinor:amount.minorUnits.toString(),periodStart,periodEnd};
    await this.db.run("INSERT INTO budgets(id,entity_id,name,category,currency,amount_minor,period_start,period_end,is_active,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)",[item.id,item.entityId,item.name,item.category,item.currency,item.amountMinor,item.periodStart,item.periodEnd,now()]);
    return item;
  }
  async listBudgets(entityId:FinanceEntity):Promise<readonly FinanceBudget[]> {
    return this.db.query<FinanceBudget>("SELECT id,entity_id AS entityId,name,category,currency,CAST(amount_minor AS TEXT) AS amountMinor,period_start AS periodStart,period_end AS periodEnd FROM budgets WHERE entity_id=? AND is_active=1 ORDER BY period_start DESC,name",[entityId]);
  }
  async createSavingsGoal(input:{entityId:FinanceEntity;name:string;targetAmount:string;currency?:string;targetDate?:string}):Promise<SavingsGoal>{
    const name=input.name.trim();if(name.length<2||name.length>80)throw new Error("Savings goal name must contain 2–80 characters.");
    const currency=currencyCode(input.currency??"ETB"),target=parseDecimalAmount(input.targetAmount,currency);
    const targetDate=input.targetDate?dateOnly(input.targetDate):null;
    const goal:SavingsGoal={id:id(),entityId:input.entityId,name,currency,targetMinor:target.minorUnits.toString(),savedMinor:"0",targetDate,status:"active"};
    await this.db.run("INSERT INTO savings_goals(id,entity_id,name,currency,target_minor,saved_minor,target_date,status,created_at) VALUES(?,?,?,?,?,0,?,'active',?)",[goal.id,goal.entityId,goal.name,goal.currency,goal.targetMinor,goal.targetDate,now()]);
    return goal;
  }
  async listSavingsGoals(entityId:FinanceEntity):Promise<readonly SavingsGoal[]>{
    return this.db.query<SavingsGoal>("SELECT id,entity_id AS entityId,name,currency,CAST(target_minor AS TEXT) AS targetMinor,CAST(saved_minor AS TEXT) AS savedMinor,target_date AS targetDate,status FROM savings_goals WHERE entity_id=? ORDER BY created_at DESC",[entityId]);
  }
  async addSavingsContribution(entityId:FinanceEntity,goalId:string,amount:string):Promise<SavingsGoal>{
    const goal=(await this.db.query<SavingsGoal>("SELECT id,entity_id AS entityId,name,currency,CAST(target_minor AS TEXT) AS targetMinor,CAST(saved_minor AS TEXT) AS savedMinor,target_date AS targetDate,status FROM savings_goals WHERE id=? AND entity_id=? AND status='active'",[goalId,entityId]))[0];
    if(!goal)throw new Error("Savings goal is unavailable in this workspace.");
    const contribution=parseDecimalAmount(amount,goal.currency);
    if(contribution.minorUnits<=0n)throw new Error("Savings contribution must be greater than zero.");
    const total=BigInt(goal.savedMinor)+contribution.minorUnits;
    if(total>BigInt(goal.targetMinor))throw new Error("Contribution exceeds the remaining goal amount.");
    await this.db.run("UPDATE savings_goals SET saved_minor=?,status=? WHERE id=? AND entity_id=? AND status='active'",[total.toString(),total===BigInt(goal.targetMinor)?"completed":"active",goalId,entityId]);
    return {...goal,savedMinor:total.toString(),status:total===BigInt(goal.targetMinor)?"completed":"active"};
  }
}
