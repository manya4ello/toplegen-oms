/**
 * Pure helper functions for the Balances domain.
 *
 * All functions are stateless and dependency-free — no NestJS DI, no service
 * calls. Extracted from BalancesService to keep the service focused on
 * orchestration and state management.
 */

import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import type {
  BalanceEntryListItem,
  BalanceFollowUpPriority,
  BalanceReconciliationEvent,
  BalanceReconciliationState,
  BalanceResolutionOutcome,
  BalanceResolutionReason,
  CompanyBalanceSnapshot,
} from './balances.types';

// ---------------------------------------------------------------------------
// Reconciliation event helpers
// ---------------------------------------------------------------------------

export function appendReconciliationEvent(
  entry: BalanceEntryListItem,
  actor: AuthUser,
  action: BalanceReconciliationEvent['action'],
  summary: string,
): void {
  const event: BalanceReconciliationEvent = {
    id: `${entry.id}-evt-${entry.reconciliationHistory.length + 1}`,
    at: new Date().toISOString(),
    actor: actor.displayName,
    action,
    summary,
  };

  entry.reconciliationHistory = [event, ...entry.reconciliationHistory].slice(0, 12);
  entry.lastActionAt = event.at;
  entry.lastActionBy = event.actor;
}

export function parseReconciliationHistory(value: unknown): BalanceReconciliationEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null,
    )
    .map((item) => ({
      id: readStringField(item, 'id'),
      at: readStringField(item, 'at'),
      actor: readStringField(item, 'actor') || 'Unknown',
      action: readActionField(item.action),
      summary: readStringField(item, 'summary'),
    }))
    .filter((item) => item.id && item.at && item.summary)
    .sort((left, right) => right.at.localeCompare(left.at));
}

export function readStringField(item: Record<string, unknown>, key: string): string {
  const value = item[key];
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

export function readActionField(value: unknown): BalanceReconciliationEvent['action'] {
  return value === 'status_updated' || value === 'rescheduled' || value === 'settled'
    ? value
    : 'seeded';
}

export function toPrismaReconciliation(
  history: BalanceReconciliationEvent[],
): Prisma.InputJsonValue {
  return history as unknown as Prisma.InputJsonValue;
}

// ---------------------------------------------------------------------------
// Priority / state parsers
// ---------------------------------------------------------------------------

export function parsePriority(value: string | null): BalanceFollowUpPriority | null {
  return isValidPriority(value) ? value : null;
}

export function parseReconciliationState(value: string | null): BalanceReconciliationState {
  return value === 'follow_up' || value === 'evidence_pending' || value === 'resolved'
    ? value
    : 'open';
}

export function parseResolutionOutcome(value: string | null): BalanceResolutionOutcome | null {
  return value === 'paid' ||
    value === 'written_off' ||
    value === 'credit_note_pending' ||
    value === 'rescheduled_agreement'
    ? value
    : null;
}

export function parseResolutionReason(value: string | null): BalanceResolutionReason | null {
  return value === 'customer_payment_received' ||
    value === 'supplier_payment_sent' ||
    value === 'commercial_writeoff' ||
    value === 'credit_note_expected' ||
    value === 'payment_plan_confirmed'
    ? value
    : null;
}

export function isValidPriority(value: unknown): value is BalanceFollowUpPriority {
  return value === 'normal' || value === 'attention' || value === 'critical';
}

export function priorityRank(priority: BalanceFollowUpPriority | null): number {
  if (priority === 'critical') return 3;
  if (priority === 'attention') return 2;
  return 1;
}

// Numeric-tolerant (BUG-155): settle now normalises to a 2-decimal string, so
// a fully-settled entry is '0.00', not the literal '0'.
export function isFullySettled(remainingAmount: string): boolean {
  return Number.parseFloat(remainingAmount) === 0;
}

export function resolveReconciliationState(
  remainingAmount: string,
  resolutionDocumentId: string | null,
): BalanceReconciliationState {
  if (!isFullySettled(remainingAmount)) return 'follow_up';
  return resolutionDocumentId ? 'resolved' : 'evidence_pending';
}

// ---------------------------------------------------------------------------
// View / summary builders (pure — take inputs, produce outputs)
// ---------------------------------------------------------------------------

export function sumEntries(entries: BalanceEntryListItem[], kinds: string[]): string {
  const filtered = entries.filter((entry) => kinds.includes(entry.kind));
  if (filtered.length === 0) return '0';
  return filtered.map((entry) => entry.amount).join(' + ');
}

export function buildCompanyTimeline(entries: BalanceEntryListItem[]) {
  const events = entries
    .flatMap((entry) =>
      entry.reconciliationHistory.map((event) => ({
        at: event.at,
        label: `${entry.referenceNo}: ${event.summary}`,
        actor: event.actor,
      })),
    )
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, 8);

  if (events.length > 0) return events;

  return [
    {
      at: '2026-04-01T14:00:00Z',
      label: 'Financial snapshot prepared for operational control',
      actor: 'Accountant',
    },
  ];
}

export function buildCompanySnapshots(entries: BalanceEntryListItem[]): CompanyBalanceSnapshot[] {
  const companyIds = Array.from(new Set(entries.map((entry) => entry.companyId)));
  return companyIds.map((companyId) => {
    const companyEntries = entries.filter((e) => e.companyId === companyId);
    const first = companyEntries[0];
    return {
      companyId,
      companyName: first?.companyName ?? companyId,
      receivables: sumEntries(companyEntries, ['receivable']),
      payables: sumEntries(companyEntries, ['payable']),
      advances: sumEntries(companyEntries, ['advance_received', 'advance_issued']),
      overdueCount: companyEntries.filter((e) => e.status === 'overdue').length,
    };
  });
}

export function buildRecommendedNextAction(
  entry: BalanceEntryListItem,
  flags: string[],
): string {
  if (flags.includes('overdue_without_owner')) {
    return 'Assign a follow-up owner before the next collections or AP review.';
  }
  if (entry.reconciliationState === 'evidence_pending') {
    return 'Attach final settlement evidence or confirm document status before closing the balance item.';
  }
  if (flags.includes('strong_document_candidate_available')) {
    return 'Review the strongest candidate document and attach it if it really closes this balance item.';
  }
  if (flags.includes('evidence_not_issued')) {
    return 'Promote the linked document to issued/received before treating this item as reconciled.';
  }
  if (flags.includes('evidence_missing')) {
    return 'Request settlement evidence or credit-note backing before final reconciliation.';
  }
  if (flags.includes('cross_document_match_missing')) {
    return 'No related document candidate was found; collect supporting evidence from the linked business object.';
  }
  if (flags.includes('partial_balance_remaining')) {
    return 'Keep the item in follow-up and verify the remaining open amount against the latest agreement.';
  }
  return 'No immediate action required; keep the reconciliation trail for audit support.';
}

export function buildDecisionSummary(
  entry: BalanceEntryListItem,
  linkedResolutionDocument: BalanceEntryListItem['resolutionDocuments'][number] | null,
  matchingCandidates: BalanceEntryListItem['matchingCandidates'],
): string {
  if (linkedResolutionDocument) {
    return `Linked evidence ${linkedResolutionDocument.documentNo} is already attached to this balance entry.`;
  }
  const strongestCandidate = matchingCandidates[0];
  if (strongestCandidate) {
    return `Best candidate is ${strongestCandidate.documentNo} with score ${strongestCandidate.matchScore}: ${strongestCandidate.matchReason}.`;
  }
  if (entry.referenceType === 'legacy_open_balance') {
    return 'Legacy open balance has no related business-object document candidate yet.';
  }
  return `No matching document candidate found for ${entry.referenceType} ${entry.referenceNo}.`;
}
