import type { Prisma } from '@prisma/client';
import type { InboxSourceSnapshot } from './inbox-extraction-source.service';

/** Internal worker authority. HTTP extraction payloads cannot supply these callbacks. */
export interface ExtractionAutomationGuard {
  assertSource(snapshot: InboxSourceSnapshot): void;
  authorize(
    tx: Prisma.TransactionClient,
    reserveTokens?: number,
  ): Promise<void>;
}

export class AutomationStop extends Error {
  constructor(
    readonly outcome:
      | 'budget_denied'
      | 'source_changed'
      | 'interrupted'
      | 'denied',
  ) {
    super(outcome);
  }
}
