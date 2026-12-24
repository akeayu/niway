import type { CurrencyCode } from "../domain/money.js";

/** Stable identifiers are strings at the storage boundary; semantic names prevent scope confusion. */
export type WorkspaceId = string;
export type LegalEntityId = string;
export type BranchId = string;
export type AccountingBookId = string;
export type AccountingActorId = string;
export type AccountingCommandId = string;
export type AccountingJournalId = string;

export interface AccountingScope {
  readonly workspaceId: WorkspaceId;
  readonly legalEntityId: LegalEntityId;
  readonly branchId?: BranchId;
  readonly accountingBookId: AccountingBookId;
}

export interface CurrencyAmount {
  /** Exact ISO 4217-style three-letter code. */
  readonly currency: CurrencyCode;
  /** Versioned currency precision policy, 0–6 decimal places. */
  readonly scale: number;
  /** Unsigned integer minor units encoded as a decimal string. */
  readonly minorUnits: string;
}

export interface AccountingCalendarInput {
  readonly system: "ETHIOPIAN" | "GREGORIAN";
  readonly algorithmVersion: string;
}

export interface AccountingSource {
  readonly module: string;
  readonly recordType: string;
  readonly recordId: string;
  readonly documentId?: string;
}

export interface AccountingJournalCommandLine {
  readonly accountId: string;
  readonly transactionDebit: CurrencyAmount;
  readonly transactionCredit: CurrencyAmount;
  readonly functionalDebit: CurrencyAmount;
  readonly functionalCredit: CurrencyAmount;
  readonly exchangeRateId?: string;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly memo?: string;
}

/**
 * Canonical, immutable posting intent. Idempotency is scoped to the accounting
 * book, not merely to the legacy entity ID.
 */
export interface AccountingJournalCommand {
  readonly schemaVersion: 1;
  readonly commandId: AccountingCommandId;
  readonly idempotencyKey: string;
  readonly scope: AccountingScope;
  readonly effectiveDate: string;
  readonly recordedAt: string;
  readonly calendarInput: AccountingCalendarInput;
  readonly source: AccountingSource;
  readonly actorId: AccountingActorId;
  readonly lines: readonly AccountingJournalCommandLine[];
  readonly reversalOfJournalId?: AccountingJournalId;
}

export type AccountingCommandStatus =
  | "pending_approval"
  | "approved"
  | "rejected"
  | "posted";

export interface AccountingCommandReceipt {
  readonly commandId: AccountingCommandId;
  readonly idempotencyKey: string;
  readonly accountingBookId: AccountingBookId;
  readonly payloadHash: string;
  readonly status: AccountingCommandStatus;
  readonly revision: number;
  readonly journalId?: AccountingJournalId;
  readonly updatedAt: string;
}

export interface AccountingApprovalDecision {
  readonly decisionId: string;
  readonly commandId: AccountingCommandId;
  readonly actorId: AccountingActorId;
  readonly outcome: "approved" | "rejected" | "returned_for_edit";
  readonly reason: string;
  readonly decidedAt: string;
  readonly policyVersion: string;
}

export interface AccountingPostedJournal {
  readonly command: AccountingJournalCommand;
  readonly journalId: AccountingJournalId;
  readonly postedAt: string;
  readonly contentHash: string;
}

export interface AccountingAuditEvent {
  readonly eventId: string;
  readonly scope: AccountingScope;
  readonly aggregateType: "journal" | "accounting_command" | "accounting_period" | "approval";
  readonly aggregateId: string;
  readonly eventType: string;
  readonly actorId: AccountingActorId;
  readonly occurredAt: string;
  readonly reason?: string;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AccountingOutboxEvent {
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * Every operation in this unit of work MUST share one database transaction.
 * Implementations must not acknowledge partial persistence. SQLite adapters
 * use BEGIN IMMEDIATE/plugin transactions; remote adapters use serializable or
 * equivalent conflict-detecting transactions.
 */
export interface AccountingUnitOfWork {
  findCommandReceipt(accountingBookId: AccountingBookId, idempotencyKey: string): Promise<AccountingCommandReceipt | null>;
  insertCommandReceipt(receipt: AccountingCommandReceipt): Promise<"inserted" | "duplicate">;
  updateCommandReceipt(receipt: AccountingCommandReceipt, expectedRevision: number): Promise<boolean>;
  insertPostedJournal(journal: AccountingPostedJournal): Promise<void>;
  appendAuditEvent(event: AccountingAuditEvent): Promise<void>;
  enqueueOutboxEvent(event: AccountingOutboxEvent): Promise<"inserted" | "duplicate">;
}

export interface AccountingRepository {
  transaction<T>(work: (unit: AccountingUnitOfWork) => Promise<T>): Promise<T>;
}

function requireText(value: string, label: string): void {
  if (!value.trim()) throw new Error(label + " is required.");
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validOffsetTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value)) && /(Z|[+-]\d{2}:\d{2})$/.test(value);
}

function amountMinor(value: CurrencyAmount, label: string): bigint {
  if (!/^[A-Z]{3}$/.test(value.currency) || !Number.isInteger(value.scale) || value.scale < 0 || value.scale > 6) {
    throw new Error(label + " has an invalid currency scale.");
  }
  if (!/^(0|[1-9]\d*)$/.test(value.minorUnits)) {
    throw new Error(label + " must use unsigned integer minor units.");
  }
  return BigInt(value.minorUnits);
}

function validateAmountPair(debit: CurrencyAmount, credit: CurrencyAmount, label: string): "debit" | "credit" {
  if (debit.currency !== credit.currency || debit.scale !== credit.scale) {
    throw new Error(label + " debit and credit must use the same currency and scale.");
  }
  const debitMinor = amountMinor(debit, label + " debit");
  const creditMinor = amountMinor(credit, label + " credit");
  if ((debitMinor > 0n) === (creditMinor > 0n)) {
    throw new Error(label + " must contain exactly one positive debit or credit.");
  }
  return debitMinor > 0n ? "debit" : "credit";
}

/** Runtime guard for the multi-currency, functional-currency-balanced command contract. */
export function validateAccountingJournalCommand(command: AccountingJournalCommand): void {
  if (command.schemaVersion !== 1) throw new Error("Unsupported accounting command schema version.");
  requireText(command.commandId, "Command ID");
  requireText(command.idempotencyKey, "Idempotency key");
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(command.idempotencyKey)) {
    throw new Error("Idempotency key must contain 8–128 safe characters.");
  }
  requireText(command.scope.workspaceId, "Workspace ID");
  requireText(command.scope.legalEntityId, "Legal entity ID");
  requireText(command.scope.accountingBookId, "Accounting book ID");
  if (command.scope.branchId !== undefined) requireText(command.scope.branchId, "Branch ID");
  requireText(command.actorId, "Actor ID");
  requireText(command.source.module, "Source module");
  requireText(command.source.recordType, "Source record type");
  requireText(command.source.recordId, "Source record ID");
  requireText(command.calendarInput.algorithmVersion, "Calendar algorithm version");
  if (!validIsoDate(command.effectiveDate)) throw new Error("Effective date must be a valid Gregorian ISO date.");
  if (!validOffsetTimestamp(command.recordedAt)) throw new Error("Recorded timestamp requires UTC or an explicit offset.");
  if (command.lines.length < 2) throw new Error("At least two accounting journal lines are required.");

  let functionalCurrency: CurrencyCode | undefined;
  let functionalScale: number | undefined;
  let functionalDebits = 0n;
  let functionalCredits = 0n;
  const transactionScales = new Map<CurrencyCode, number>();

  for (const line of command.lines) {
    requireText(line.accountId, "Journal line account ID");
    const transactionSide = validateAmountPair(line.transactionDebit, line.transactionCredit, "Transaction amount");
    const functionalSide = validateAmountPair(line.functionalDebit, line.functionalCredit, "Functional amount");
    if (transactionSide !== functionalSide) {
      throw new Error("Transaction and functional currency debit/credit directions must match.");
    }
    if (line.transactionDebit.currency !== line.functionalDebit.currency && !line.exchangeRateId?.trim()) {
      throw new Error("A foreign-currency journal line requires a persisted exchange-rate snapshot ID.");
    }
    const priorScale = transactionScales.get(line.transactionDebit.currency);
    if (priorScale !== undefined && priorScale !== line.transactionDebit.scale) {
      throw new Error("A transaction currency cannot use multiple scales in one journal.");
    }
    transactionScales.set(line.transactionDebit.currency, line.transactionDebit.scale);
    if (functionalCurrency === undefined) {
      functionalCurrency = line.functionalDebit.currency;
      functionalScale = line.functionalDebit.scale;
    } else if (functionalCurrency !== line.functionalDebit.currency || functionalScale !== line.functionalDebit.scale) {
      throw new Error("All journal lines must use one functional currency and scale.");
    }
    if (transactionSide === "debit") {
      functionalDebits += amountMinor(line.functionalDebit, "Functional debit");
    } else {
      functionalCredits += amountMinor(line.functionalCredit, "Functional credit");
    }
    for (const [key, value] of Object.entries(line.dimensions)) {
      requireText(key, "Dimension key");
      requireText(value, "Dimension value");
    }
    if (line.exchangeRateId !== undefined) requireText(line.exchangeRateId, "Exchange-rate snapshot ID");
    if (line.memo !== undefined && line.memo.length > 500) throw new Error("Journal line memo cannot exceed 500 characters.");
  }
  if (functionalDebits !== functionalCredits) {
    throw new Error("Accounting journal must balance in functional currency.");
  }
  if (command.reversalOfJournalId !== undefined) requireText(command.reversalOfJournalId, "Reversal journal ID");
}
