import { describe, expect, it } from "vitest";
import { currencyCode } from "../src/domain/money.js";
import { legacyEntityAccountingScope, validateAccountingJournalCommand, validateCurrencyPolicy, validateExchangeRateSnapshot, validateLegacyEntityBookMapping, type AccountingJournalCommand, type CurrencyAmount, type LegacyEntityBookMapping } from "../src/accounting/contracts.js";

const amount = (minorUnits: string, currency = "ETB", scale = 2): CurrencyAmount => ({
  minorUnits, currency: currencyCode(currency), currencyPolicyVersion: currency.toLowerCase() + "-policy-v1", scale
});

function command(overrides: Partial<AccountingJournalCommand> = {}): AccountingJournalCommand {
  return {
    schemaVersion: 1,
    commandId: "command-0001",
    idempotencyKey: "accounting-command-01",
    scope: { workspaceId: "workspace-1", legalEntityId: "legal-entity-1", accountingBookId: "book-statutory" },
    effectiveDate: "2026-12-24",
    recordedAt: "2026-12-24T10:00:00+03:00",
    calendarInput: { system: "GREGORIAN", algorithmVersion: "gc-iso-1" },
    source: { module: "manual-journal", recordType: "journal", recordId: "source-1" },
    actorId: "actor-1",
    lines: [
      { accountId: "cash", transactionDebit: amount("12500"), transactionCredit: amount("0"), functionalDebit: amount("12500"), functionalCredit: amount("0"), dimensions: {} },
      { accountId: "equity", transactionDebit: amount("0"), transactionCredit: amount("12500"), functionalDebit: amount("0"), functionalCredit: amount("12500"), dimensions: {} }
    ],
    ...overrides
  };
}

describe("shared accounting command contract", () => {
  it("accepts a balanced, book-scoped, idempotent functional-currency journal", () => {
    expect(() => validateAccountingJournalCommand(command())).not.toThrow();
  });

  it("rejects a functional-currency imbalance even when transaction amounts are otherwise balanced", () => {
    const value = command();
    const lines = [...value.lines];
    lines[1] = { ...lines[1]!, functionalCredit: amount("12499") };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/balance in functional currency/i);
  });

  it("rejects transaction/functional debit-credit direction mismatch", () => {
    const value = command();
    const lines = [...value.lines];
    lines[0] = { ...lines[0]!, functionalDebit: amount("0"), functionalCredit: amount("12500") };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/directions must match/i);
  });

  it("requires an exchange-rate snapshot reference for foreign-currency lines", () => {
    const value = command();
    const lines = [...value.lines];
    lines[0] = { ...lines[0]!, transactionDebit: amount("100", "USD"), transactionCredit: amount("0", "USD") };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/exchange-rate snapshot/i);
    lines[0] = { ...lines[0]!, exchangeRateId: "fx-snapshot-2026-12-24" };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).not.toThrow();
  });

  it("rejects floating-point-style amounts and invalid currency precision", () => {
    const value = command();
    const lines = [...value.lines];
    lines[0] = { ...lines[0]!, transactionDebit: amount("125.00") };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/unsigned integer minor units/i);
    lines[0] = { ...lines[0]!, transactionDebit: amount("12500", "ETB", 7), transactionCredit: amount("0", "ETB", 7) };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/invalid currency scale/i);
  });

  it("requires one versioned currency precision policy per currency within a journal", () => {
    const value = command();
    const lines = [...value.lines];
    lines[1] = { ...lines[1]!, transactionCredit: { ...amount("12500"), currencyPolicyVersion: "etb-policy-v2" } };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/same currency and precision policy/i);
  });

  it("validates versioned currency policies and exact rational exchange-rate snapshots", () => {
    expect(() => validateCurrencyPolicy({
      currency: currencyCode("ETB"), version: "etb-v1", scale: 2, roundingMode: "half_even", effectiveFrom: "2026-01-01"
    })).not.toThrow();
    expect(() => validateCurrencyPolicy({
      currency: currencyCode("ETB"), version: "etb-v1", scale: 7, roundingMode: "half_even", effectiveFrom: "2026-01-01"
    })).toThrow(/scale must be between/i);
    expect(() => validateExchangeRateSnapshot({
      id: "fx-1", baseCurrency: currencyCode("USD"), quoteCurrency: currencyCode("ETB"),
      numerator: "125", denominator: "1", source: "approved-rate-source",
      observedAt: "2026-12-24T09:00:00Z", capturedAt: "2026-12-24T09:01:00Z"
    })).not.toThrow();
    expect(() => validateExchangeRateSnapshot({
      id: "fx-2", baseCurrency: currencyCode("USD"), quoteCurrency: currencyCode("ETB"),
      numerator: "125.5", denominator: "1", source: "approved-rate-source",
      observedAt: "2026-12-24T09:00:00Z", capturedAt: "2026-12-24T09:01:00Z"
    })).toThrow(/positive integer rational/i);
  });

  it("requires a verified explicit legacy entity-to-book mapping without deriving scope IDs", () => {
    const mapping: LegacyEntityBookMapping = {
      legacyEntityId: "legacy-business-1",
      scope: { workspaceId: "workspace-1", legalEntityId: "legal-entity-1", accountingBookId: "book-statutory" },
      mappingVersion: "legacy-map-v1",
      verifiedAt: "2026-12-24T10:00:00Z",
      verifiedBy: "owner-1"
    };
    expect(() => validateLegacyEntityBookMapping(mapping)).not.toThrow();
    expect(legacyEntityAccountingScope(mapping)).toEqual(mapping.scope);
    expect(() => validateLegacyEntityBookMapping({ ...mapping, verifiedBy: "" })).toThrow(/verifier is required/i);
    expect(() => validateLegacyEntityBookMapping({ ...mapping, verifiedAt: "unverified" })).toThrow(/verified timestamp/i);
  });

  it("rejects invalid dates and unsafe idempotency keys", () => {
    const value = command();
    expect(() => validateAccountingJournalCommand({ ...value, effectiveDate: "2026-02-30" })).toThrow(/valid Gregorian ISO date/i);
    expect(() => validateAccountingJournalCommand({ ...value, idempotencyKey: "short" })).toThrow(/8–128 safe characters/i);
  });
});
