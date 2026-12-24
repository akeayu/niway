import type {
  AccountingCommandReceipt, AccountingJournalCommand, AccountingPostedJournal,
  AccountingRepository
} from "./contracts.js";
import { validateAccountingJournalCommand } from "./contracts.js";
import { evaluateAccountingPostingGuards } from "./sqlite-repository.js";

export type AccountingCommandPostResult =
  | { readonly status: "pending_approval"; readonly receipt: AccountingCommandReceipt }
  | { readonly status: "posted" | "duplicate"; readonly receipt: AccountingCommandReceipt; readonly journal: AccountingPostedJournal | null };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

async function commandHash(command: AccountingJournalCommand): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto SHA-256 is unavailable.");
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(command)));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Canonical accounting command entrypoint. Guard evaluation, receipt state,
 * posted journal, audit event and outbox event all commit in one repository
 * transaction. A missing/closed period or missing policy aborts the transaction.
 */
export async function postAccountingJournalCommand(
  repository: AccountingRepository,
  command: AccountingJournalCommand,
  now: () => string = () => new Date().toISOString()
): Promise<AccountingCommandPostResult> {
  validateAccountingJournalCommand(command);
  const payloadHash = await commandHash(command);

  return repository.transaction(async unit => {
    let receipt = await unit.findCommandReceipt(command.scope.accountingBookId, command.idempotencyKey);
    if (receipt) {
      if (receipt.commandId !== command.commandId || receipt.payloadHash !== payloadHash) {
        throw new Error("Accounting idempotency key was already used for a different command.");
      }
      if (receipt.status === "posted") return { status: "duplicate", receipt, journal: null };
      if (receipt.status === "rejected") throw new Error("Accounting command has been rejected.");
    }

    const guard = await evaluateAccountingPostingGuards(unit, command);
    const timestamp = now();

    if (guard.status === "pending_approval") {
      if (!receipt) {
        receipt = {
          commandId: command.commandId,
          idempotencyKey: command.idempotencyKey,
          accountingBookId: command.scope.accountingBookId,
          payloadHash,
          status: "pending_approval",
          revision: 1,
          updatedAt: timestamp
        };
        await unit.insertCommandReceipt(receipt);
      } else if (receipt.status !== "pending_approval") {
        const next: AccountingCommandReceipt = {
          ...receipt, status: "pending_approval", revision: receipt.revision + 1, updatedAt: timestamp
        };
        if (!(await unit.updateCommandReceipt(next, receipt.revision))) {
          throw new Error("Accounting command receipt changed concurrently; retry the command.");
        }
        receipt = next;
      }
      await unit.appendAuditEvent({
        eventId: "accounting-approval-required-" + command.commandId,
        scope: command.scope,
        aggregateType: "accounting_command",
        aggregateId: command.commandId,
        eventType: "accounting.command.pending_approval",
        actorId: command.actorId,
        occurredAt: timestamp,
        metadata: { policyVersion: guard.policy.version, requiredApprovals: Math.max(guard.policy.minimumApprovals, guard.policy.requireMakerChecker ? 1 : 0), receivedApprovals: guard.approvals }
      });
      await unit.enqueueOutboxEvent({
        eventId: "accounting-approval-outbox-" + command.commandId,
        idempotencyKey: "accounting-approval-required:" + command.commandId,
        aggregateId: command.commandId,
        aggregateVersion: receipt.revision,
        eventType: "accounting.command.pending_approval",
        occurredAt: timestamp,
        payload: { commandId: command.commandId, accountingBookId: command.scope.accountingBookId, policyVersion: guard.policy.version }
      });
      return { status: "pending_approval", receipt };
    }

    const journalId = "journal-" + command.commandId;
    const journal: AccountingPostedJournal = {
      command,
      journalId,
      postedAt: timestamp,
      contentHash: payloadHash
    };

    if (!receipt) {
      receipt = {
        commandId: command.commandId,
        idempotencyKey: command.idempotencyKey,
        accountingBookId: command.scope.accountingBookId,
        payloadHash,
        status: "approved",
        revision: 1,
        updatedAt: timestamp
      };
      await unit.insertCommandReceipt(receipt);
    }
    await unit.insertPostedJournal(journal);
    const postedReceipt: AccountingCommandReceipt = {
      ...receipt,
      status: "posted",
      revision: receipt.revision + 1,
      journalId,
      updatedAt: timestamp
    };
    if (!(await unit.updateCommandReceipt(postedReceipt, receipt.revision))) {
      throw new Error("Accounting command receipt changed concurrently; posting was rolled back.");
    }
    await unit.appendAuditEvent({
      eventId: "accounting-journal-posted-" + command.commandId,
      scope: command.scope,
      aggregateType: "journal",
      aggregateId: journalId,
      eventType: "accounting.journal.posted",
      actorId: command.actorId,
      occurredAt: timestamp,
      metadata: { commandId: command.commandId, idempotencyKey: command.idempotencyKey, contentHash: payloadHash, fiscalPeriodId: guard.period.periodId, policyVersion: guard.policy.version }
    });
    await unit.enqueueOutboxEvent({
      eventId: "accounting-journal-outbox-" + command.commandId,
      idempotencyKey: "accounting-journal-posted:" + command.commandId,
      aggregateId: journalId,
      aggregateVersion: postedReceipt.revision,
      eventType: "accounting.journal.posted",
      occurredAt: timestamp,
      payload: { commandId: command.commandId, journalId, accountingBookId: command.scope.accountingBookId, contentHash: payloadHash }
    });
    return { status: "posted", receipt: postedReceipt, journal };
  });
}
