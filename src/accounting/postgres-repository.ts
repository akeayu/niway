import type { Pool, PoolClient } from "pg";
import type { AccountingRepository, AccountingUnitOfWork } from "./contracts.js";
import { makeAccountingUnitOfWork, type AccountingSqliteExecutor, type SqlValue } from "./sqlite-repository.js";

/**
 * PostgreSQL adapter for the canonical accounting UoW. SQL compatibility is
 * intentionally limited to the shared UoW statement vocabulary; every call
 * uses one checked-out client and one SERIALIZABLE transaction.
 */
function postgresStatement(sql:string):string {
  let index=0;
  let statement=sql.replace(/INSERT OR IGNORE INTO/gi,"INSERT INTO");
  statement=statement.replace(/\?/g,()=>"$"+(++index));
  statement=statement.replace(/\b([a-z_][a-z0-9_.]*)\s+IS\s+(\$\d+)/gi,"$1 IS NOT DISTINCT FROM $2");
  if(/^\s*INSERT\s+INTO\b/i.test(statement)&&! /\bON\s+CONFLICT\b/i.test(statement)) statement+=" ON CONFLICT DO NOTHING";
  return statement;
}
function executor(client:PoolClient):AccountingSqliteExecutor {
 return {
  async run(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return r.rowCount??0;},
  async get<T extends object>(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return (r.rows[0] as T|undefined)??null;},
  async all<T extends object>(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return r.rows as T[];}
 };
}
export class PostgresAccountingRepository implements AccountingRepository {
 constructor(private readonly pool:Pool){}
 async transaction<T>(work:(unit:AccountingUnitOfWork)=>Promise<T>):Promise<T>{
  const client=await this.pool.connect();
  try{
   await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
   const result=await work(makeAccountingUnitOfWork(executor(client)));
   await client.query("COMMIT");
   return result;
  }catch(error){
   try{await client.query("ROLLBACK");}catch{/* retain the original transaction error */}
   throw error;
  }finally{client.release();}
 }
}
