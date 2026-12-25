import type { Pool, PoolClient } from "pg";
import type { AccountingRepository, AccountingUnitOfWork } from "./contracts.js";
import { makeAccountingUnitOfWork, type AccountingSqliteExecutor, type SqlValue } from "./sqlite-repository.js";
import { makeReceivablesUnit } from "./receivables-sqlite-repository.js";
import type { ReceivablesRepository, ReceivablesUnitOfWork } from "./receivables-contracts.js";

/**
 * PostgreSQL adapter for canonical accounting and AR/AP repositories.
 * Both adapters use one checked-out client and one SERIALIZABLE transaction;
 * document writes and canonical journal posting therefore share one commit.
 */
export function postgresStatement(sql:string):string {
  let index=0;
  let statement=sql.replace(/INSERT OR IGNORE INTO/gi,"INSERT INTO");
  statement=statement.replace(/\?/g,()=>"$"+(++index));
  statement=statement.replace(/\b([a-z_][a-z0-9_.]*)\s+IS\s+(\$\d+)/gi,"$1 IS NOT DISTINCT FROM $2");
  statement=statement.replace(/(\$\d+)\s+IS\s+NULL/gi,"$1::text IS NULL");
  if(/^\s*INSERT\s+INTO\b/i.test(statement)&&! /\bON\s+CONFLICT\b/i.test(statement)) statement+=" ON CONFLICT DO NOTHING";
  return statement;
}
export function postgresExecutor(client:PoolClient):AccountingSqliteExecutor {
 return {
  async run(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return r.rowCount??0;},
  async get<T extends object>(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return (r.rows[0] as T|undefined)??null;},
  async all<T extends object>(sql:string,values:readonly SqlValue[]=[]){const r=await client.query(postgresStatement(sql),[...values]);return r.rows as T[];}
 };
}
async function inSerializableTransaction<T>(pool:Pool,work:(client:PoolClient)=>Promise<T>):Promise<T>{
 const client=await pool.connect();
 try{await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");const result=await work(client);await client.query("COMMIT");return result;}
 catch(error){try{await client.query("ROLLBACK");}catch{/* preserve original failure */}throw error;}
 finally{client.release();}
}
export class PostgresAccountingRepository implements AccountingRepository {
 constructor(private readonly pool:Pool){}
 transaction<T>(work:(unit:AccountingUnitOfWork)=>Promise<T>):Promise<T>{
  return inSerializableTransaction(this.pool,client=>work(makeAccountingUnitOfWork(postgresExecutor(client))));
 }
}
export class PostgresReceivablesRepository implements ReceivablesRepository {
 constructor(private readonly pool:Pool,private readonly now:()=>string=()=>new Date().toISOString()){}
 transaction<T>(work:(unit:ReceivablesUnitOfWork)=>Promise<T>):Promise<T>{
  return inSerializableTransaction(this.pool,async client=>{
   const db=postgresExecutor(client),accounting=makeAccountingUnitOfWork(db);
   return work(makeReceivablesUnit(db,accounting,this.now));
  });
 }
}
