import { describe, expect, it } from "vitest";
import { currencyCode } from "../src/domain/money.js";
import { validateAccountingJournalCommand, type AccountingJournalCommand, type CurrencyAmount } from "../src/accounting/contracts.js";

const amount = (minorUnits: string, currency = "ETB", scale = 2): CurrencyAmount => ({
  minorUnits, currency: currencyCode(currency), scale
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
    lines[0] = { ...lines[0]!, transactionDebit: amount("12500", "ETB", 7) };
    expect(() => validateAccountingJournalCommand({ ...value, lines })).toThrow(/invalid currency scale/i);
  });

  it("rejects invalid dates and unsafe idempotency keys", () => {
    const value = command();
    expect(() => validateAccountingJournalCommand({ ...value, effectiveDate: "2026-02-30" })).toThrow(/valid Gregorian ISO date/i);
    expect(() => validateAccountingJournalCommand({ ...value, idempotencyKey: "short" })).toThrow(/8–128 safe characters/i);
  });
});
