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

/**
 * Explicit compatibility mapping for legacy entities. Never derive a legal
 * entity or book silently from an old entity ID; migrations must supply and
 * verify this mapping before a legacy journal is upgraded.
 */
export interface LegacyEntityBookMapping {
  readonly legacyEntityId: string;
  readonly scope: AccountingScope;
  readonly mappingVersion: string;
  readonly verifiedAt: string;
  readonly verifiedBy: AccountingActorId;
}

export function validateLegacyEntityBookMapping(mapping: LegacyEntityBookMapping): void {
  requireText(mapping.legacyEntityId, "Legacy entity ID");
  requireText(mapping.scope.workspaceId, "Mapped workspace ID");
  requireText(mapping.scope.legalEntityId, "Mapped legal entity ID");
  requireText(mapping.scope.accountingBookId, "Mapped accounting book ID");
  if (mapping.scope.branchId !== undefined) requireText(mapping.scope.branchId, "Mapped branch ID");
  requireText(mapping.mappingVersion, "Legacy mapping version");
  requireText(mapping.verifiedBy, "Legacy mapping verifier");
  if (!validOffsetTimestamp(mapping.verifiedAt)) {
    throw new Error("Legacy entity mapping requires a verified timestamp with UTC or explicit offset.");
  }
}

export function legacyEntityAccountingScope(mapping: LegacyEntityBookMapping): AccountingScope {
  validateLegacyEntityBookMapping(mapping);
  return Object.freeze({ ...mapping.scope });
}

export type CurrencyRoundingMode = "half_up" | "half_even" | "toward_zero" | "away_from_zero";

export interface CurrencyPolicy {
  readonly currency: CurrencyCode;
  readonly version: string;
  readonly scale: number;
  readonly roundingMode: CurrencyRoundingMode;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string;
}

export interface CurrencyAmount {
  /** Exact ISO 4217-style three-letter code. */
  readonly currency: CurrencyCode;
  /** Versioned currency precision policy, 0–6 decimal places. */
  readonly currencyPolicyVersion: string;
  readonly scale: number;
  /** Unsigned integer minor units encoded as a decimal string. */
  readonly minorUnits: string;
}

export interface ExchangeRateSnapshot {
  readonly id: string;
  readonly baseCurrency: CurrencyCode;
  readonly quoteCurrency: CurrencyCode;
  /** Exact positive rational quote-units per base-unit. */
  readonly numerator: string;
  readonly denominator: string;
  readonly source: string;
  readonly observedAt: string;
  readonly capturedAt: string;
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

export type AccountingPostingResult =
  | { readonly status: "posted" | "duplicate"; readonly journal: AccountingPostedJournal; readonly receipt: AccountingCommandReceipt }
  | { readonly status: "pending_approval"; readonly receipt: AccountingCommandReceipt };

export type AccountingFiscalPeriodStatus = "open" | "soft_closed" | "closed";

export interface AccountingFiscalPeriod {
  readonly periodId: string;
  readonly scope: AccountingScope;
  readonly startDate: string;
  readonly endDate: string;
  readonly status: AccountingFiscalPeriodStatus;
  readonly version: number;
  readonly updatedAt: string;
}

export interface AccountingApprovalPolicy {
  readonly policyId: string;
  readonly version: string;
  readonly scope: AccountingScope;
  readonly requireMakerChecker: boolean;
  readonly minimumApprovals: number;
  readonly allowSelfApproval: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string;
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
  findLegacyEntityBookMapping(legacyEntityId: string): Promise<LegacyEntityBookMapping | null>;
  findLegacyEntityBaseCurrency(legacyEntityId: string): Promise<CurrencyCode | null>;
  findCommandReceipt(accountingBookId: AccountingBookId, idempotencyKey: string): Promise<AccountingCommandReceipt | null>;
  findCurrencyPolicy(currency: CurrencyCode, version: string): Promise<CurrencyPolicy | null>;
  findEffectiveCurrencyPolicy(currency: CurrencyCode, effectiveDate: string): Promise<CurrencyPolicy | null>;
  insertCurrencyPolicy(policy: CurrencyPolicy): Promise<"inserted" | "duplicate">;
  findExchangeRateSnapshot(snapshotId: string): Promise<ExchangeRateSnapshot | null>;
  insertExchangeRateSnapshot(snapshot: ExchangeRateSnapshot): Promise<"inserted" | "duplicate">;
  insertLegacyEntityBookMapping(mapping: LegacyEntityBookMapping): Promise<"inserted" | "duplicate">;
  findFiscalPeriod(scope: AccountingScope, effectiveDate: string): Promise<AccountingFiscalPeriod | null>;
  insertFiscalPeriod(period: AccountingFiscalPeriod): Promise<"inserted" | "duplicate">;
  findApprovalPolicy(scope: AccountingScope, effectiveDate: string): Promise<AccountingApprovalPolicy | null>;
  insertApprovalPolicy(policy: AccountingApprovalPolicy): Promise<"inserted" | "duplicate">;
  listApprovalDecisions(commandId: AccountingCommandId): Promise<readonly AccountingApprovalDecision[]>;
  insertApprovalDecision(decision: AccountingApprovalDecision): Promise<"inserted" | "duplicate">;
  insertCommandReceipt(receipt: AccountingCommandReceipt): Promise<"inserted" | "duplicate">;
  updateCommandReceipt(receipt: AccountingCommandReceipt, expectedRevision: number): Promise<boolean>;
  insertPostedJournal(journal: AccountingPostedJournal): Promise<void>;
  appendAuditEvent(event: AccountingAuditEvent): Promise<void>;
  enqueueOutboxEvent(event: AccountingOutboxEvent): Promise<"inserted" | "duplicate">;
  persistLegacyFinancePosting(posting: LegacyFinancePosting): Promise<void>;
}

export interface LegacyFinancePosting {
  readonly legacyEntityId: string;
  readonly journal: {
    readonly id: string;
    readonly entityId: string;
    readonly idempotencyKey: string;
    readonly effectiveDate: string;
    readonly recordedAt: string;
    readonly calendarSystem: "ETHIOPIAN" | "GREGORIAN";
    readonly calendarAlgorithmVersion: string;
    readonly sourceReference: string;
    readonly postedAt: string;
    readonly reversesEntryId?: string;
    readonly contentHash: string;
    readonly lines: readonly { readonly accountId: string; readonly currency: CurrencyCode; readonly debitMinor: string; readonly creditMinor: string; readonly memo?: string }[];
  };
  readonly command: {
    readonly commandId: string;
    readonly entityId: string;
    readonly idempotencyKey: string;
    readonly payloadHash: string;
    readonly journalEntryId: string;
    readonly updatedAt: string;
  };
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

export function validateCurrencyPolicy(policy: CurrencyPolicy): void {
  if (!/^[A-Z]{3}$/.test(policy.currency)) throw new Error("Currency policy requires a three-letter currency code.");
  requireText(policy.version, "Currency policy version");
  if (!Number.isInteger(policy.scale) || policy.scale < 0 || policy.scale > 6) {
    throw new Error("Currency policy scale must be between 0 and 6.");
  }
  if (!["half_up", "half_even", "toward_zero", "away_from_zero"].includes(policy.roundingMode)) {
    throw new Error("Unsupported currency rounding mode.");
  }
  if (!validIsoDate(policy.effectiveFrom) ||
      (policy.effectiveTo !== undefined && (!validIsoDate(policy.effectiveTo) || policy.effectiveTo < policy.effectiveFrom))) {
    throw new Error("Currency policy effective dates are invalid.");
  }
}

export function validateExchangeRateSnapshot(snapshot: ExchangeRateSnapshot): void {
  requireText(snapshot.id, "Exchange-rate snapshot ID");
  if (!/^[A-Z]{3}$/.test(snapshot.baseCurrency) || !/^[A-Z]{3}$/.test(snapshot.quoteCurrency) ||
      snapshot.baseCurrency === snapshot.quoteCurrency) {
    throw new Error("Exchange-rate snapshot currencies are invalid.");
  }
  if (!/^[1-9][0-9]*$/.test(snapshot.numerator) || !/^[1-9][0-9]*$/.test(snapshot.denominator)) {
    throw new Error("Exchange rate must use a positive integer rational numerator and denominator.");
  }
  requireText(snapshot.source, "Exchange-rate source");
  if (!validOffsetTimestamp(snapshot.observedAt) || !validOffsetTimestamp(snapshot.capturedAt)) {
    throw new Error("Exchange-rate timestamps require UTC or explicit offsets.");
  }
}

function amountMinor(value: CurrencyAmount, label: string): bigint {
  if (!/^[A-Z]{3}$/.test(value.currency) || !Number.isInteger(value.scale) || value.scale < 0 || value.scale > 6) {
    throw new Error(label + " has an invalid currency scale.");
  }
  requireText(value.currencyPolicyVersion, label + " currency policy version");
  if (!/^(0|[1-9]\d*)$/.test(value.minorUnits)) {
    throw new Error(label + " must use unsigned integer minor units.");
  }
  return BigInt(value.minorUnits);
}

function validateAmountPair(debit: CurrencyAmount, credit: CurrencyAmount, label: string): "debit" | "credit" {
  if (debit.currency !== credit.currency || debit.scale !== credit.scale ||
      debit.currencyPolicyVersion !== credit.currencyPolicyVersion) {
    throw new Error(label + " debit and credit must use the same currency and precision policy.");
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
  let functionalPolicyVersion: string | undefined;
  let functionalDebits = 0n;
  let functionalCredits = 0n;
  const transactionPolicies = new Map<CurrencyCode, string>();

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
    const transactionPolicy = line.transactionDebit.scale + ":" + line.transactionDebit.currencyPolicyVersion;
    const priorPolicy = transactionPolicies.get(line.transactionDebit.currency);
    if (priorPolicy !== undefined && priorPolicy !== transactionPolicy) {
      throw new Error("A transaction currency cannot mix precision policies in one journal.");
    }
    transactionPolicies.set(line.transactionDebit.currency, transactionPolicy);
    if (functionalCurrency === undefined) {
      functionalCurrency = line.functionalDebit.currency;
      functionalScale = line.functionalDebit.scale;
      functionalPolicyVersion = line.functionalDebit.currencyPolicyVersion;
    } else if (functionalCurrency !== line.functionalDebit.currency || functionalScale !== line.functionalDebit.scale ||
        functionalPolicyVersion !== line.functionalDebit.currencyPolicyVersion) {
      throw new Error("All journal lines must use one functional currency and precision policy.");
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
