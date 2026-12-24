import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, type SqliteDatabase } from "../src/storage/sqlite.js";
import type { AsyncSqliteDatabase, SqlValue } from "../src/storage/capacitor.js";
import { CapacitorSqliteAccountingRepository, NodeSqliteAccountingRepository } from "../src/accounting/sqlite-repository.js";
import { postAccountingJournalCommand } from "../src/accounting/posting-service.js";
import type { AccountingJournalCommand, AccountingScope } from "../src/accounting/contracts.js";

const scope: AccountingScope = { workspaceId: "workspace-posting", legalEntityId: "entity-posting", accountingBookId: "book-posting" };
const makeCommand = (): AccountingJournalCommand => ({
  schemaVersion: 1,
  commandId: "command-posting-001",
  idempotencyKey: "accounting-posting-001",
  scope,
  effectiveDate: "2026-12-24",
  recordedAt: "2026-12-24T10:00:00Z",
  calendarInput: { system: "GREGORIAN", algorithmVersion: "gc-iso-1" },
  source: { module: "manual", recordType: "journal", recordId: "source-posting-1" },
  actorId: "maker-1",
  lines: [
    { accountId: "cash", transactionDebit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "1000" }, transactionCredit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "0" }, functionalDebit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "1000" }, functionalCredit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "0" }, dimensions: {} },
    { accountId: "equity", transactionDebit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "0" }, transactionCredit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "1000" }, functionalDebit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "0" }, functionalCredit: { currency: "ETB" as any, currencyPolicyVersion: "etb-v1", scale: 2, minorUnits: "1000" }, dimensions: {} }
  ]
});

class CapacitorTestDatabase implements AsyncSqliteDatabase {
  constructor(private readonly native: DatabaseSync) {}
  async execute(sql: string) { this.native.exec(sql); }
  async run(sql: string, values: readonly SqlValue[] = []) { const result = this.native.prepare(sql).run(...values); return { changes: Number(result.changes) }; }
  async query<T extends object>(sql: string, values: readonly SqlValue[] = []) { return this.native.prepare(sql).all(...values) as T[]; }
  async transaction<T>(work: (db: AsyncSqliteDatabase) => Promise<T>): Promise<T> {
    this.native.exec("BEGIN IMMEDIATE");
    try { const result = await work(this); this.native.exec("COMMIT"); return result; }
    catch (error) { this.native.exec("ROLLBACK"); throw error; }
  }
  async close() { this.native.close(); }
}

describe.each(["node", "capacitor"] as const)("canonical accounting command posting (%s)", kind => {
  let native: DatabaseSync;
  let repository: NodeSqliteAccountingRepository | CapacitorSqliteAccountingRepository;
  beforeEach(async () => {
    native = new DatabaseSync(":memory:");
    const migrations = await Promise.all(["001_finance_and_outbox.sql", "003_finance_command_receipts.sql", "008_accounting_audit_events.sql", "009_legacy_entity_book_mapping.sql", "010_accounting_uow_and_posting_guards.sql"].map(async id => ({ id, sql: await readFile(new URL("../migrations/" + id, import.meta.url), "utf8") })));
    applyMigrations(native as unknown as SqliteDatabase, migrations);
    native.prepare("INSERT INTO entities(id,display_name,base_currency,created_at) VALUES(?,?,?,?)").run("entity-posting", "Synthetic entity", "ETB", "2026-01-01T00:00:00Z");
    repository = kind === "node"
      ? new NodeSqliteAccountingRepository(native as unknown as SqliteDatabase)
      : new CapacitorSqliteAccountingRepository(new CapacitorTestDatabase(native));
  });
  afterEach(() => native.close());

  async function configure(policy: { requireMakerChecker: boolean; minimumApprovals: number; allowSelfApproval: boolean }) {
    await repository.transaction(async unit => {
      await unit.insertCurrencyPolicy({ currency: "ETB" as any, version: "etb-v1", scale: 2, roundingMode: "half_even", effectiveFrom: "2026-01-01" });
      await unit.insertFiscalPeriod({ periodId: "period-2026", scope, startDate: "2026-01-01", endDate: "2026-12-31", status: "open", version: 1, updatedAt: "2026-12-24T10:00:00Z" });
      await unit.insertApprovalPolicy({ policyId: "approval-policy", version: "v1", scope, requireMakerChecker: policy.requireMakerChecker, minimumApprovals: policy.minimumApprovals, allowSelfApproval: policy.allowSelfApproval, effectiveFrom: "2026-01-01" });
    });
  }

  it("posts journal, receipt, audit and outbox atomically, then replays idempotently", async () => {
    await configure({ requireMakerChecker: false, minimumApprovals: 0, allowSelfApproval: true });
    const command = makeCommand();
    const first = await postAccountingJournalCommand(repository, command, () => "2026-12-24T10:05:00Z");
    expect(first.status).toBe("posted");
    if (first.status !== "posted") throw new Error("Expected the command to be posted.");
    expect(first.receipt.status).toBe("posted");
    expect(first.journal?.journalId).toBe("journal-command-posting-001");
    const duplicate = await postAccountingJournalCommand(repository, command, () => "2026-12-24T10:06:00Z");
    expect(duplicate.status).toBe("duplicate");
    await repository.transaction(async unit => {
      const receipt = await unit.findCommandReceipt(scope.accountingBookId, command.idempotencyKey);
      expect(receipt?.status).toBe("posted");
      expect(receipt?.revision).toBe(2);
    });
    const rows = native.prepare("SELECT (SELECT COUNT(*) FROM accounting_posted_journals) journals, (SELECT COUNT(*) FROM accounting_uow_audit_events) audits, (SELECT COUNT(*) FROM accounting_outbox_events) outbox").get() as { journals: number; audits: number; outbox: number };
    expect(rows).toEqual({ journals: 1, audits: 1, outbox: 1 });
  });

  it("holds commands for approval and posts only after a distinct checker decision", async () => {
    await configure({ requireMakerChecker: true, minimumApprovals: 1, allowSelfApproval: false });
    const command = makeCommand();
    const pending = await postAccountingJournalCommand(repository, command, () => "2026-12-24T10:05:00Z");
    expect(pending.status).toBe("pending_approval");
    expect(pending.receipt.status).toBe("pending_approval");
    await repository.transaction(async unit => {
      await unit.insertApprovalDecision({ decisionId: "decision-checker-1", commandId: command.commandId, actorId: "checker-1", outcome: "approved", reason: "Reviewed", decidedAt: "2026-12-24T10:06:00Z", policyVersion: "v1" });
    });
    const posted = await postAccountingJournalCommand(repository, command, () => "2026-12-24T10:07:00Z");
    expect(posted.status).toBe("posted");
    expect(posted.receipt.status).toBe("posted");
  });

  it("refuses posting when a fiscal period is missing and leaves no partial command records", async () => {
    await repository.transaction(async unit => {
      await unit.insertCurrencyPolicy({ currency: "ETB" as any, version: "etb-v1", scale: 2, roundingMode: "half_even", effectiveFrom: "2026-01-01" });
      await unit.insertApprovalPolicy({ policyId: "approval-policy", version: "v1", scope, requireMakerChecker: false, minimumApprovals: 0, allowSelfApproval: true, effectiveFrom: "2026-01-01" });
    });
    const command = makeCommand();
    await expect(postAccountingJournalCommand(repository, command)).rejects.toThrow(/No fiscal period/);
    await repository.transaction(async unit => {
      expect(await unit.findCommandReceipt(scope.accountingBookId, command.idempotencyKey)).toBeNull();
    });
  });
});
