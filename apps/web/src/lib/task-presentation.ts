import type { ControlledWorkItem } from './domain';

export interface InboxClassificationCopy {
  inboxClassificationTitle: string;
  inboxClassificationNextAction: string;
  inboxClassificationUnknownSource: string;
}

type PresentableTask = Pick<
  ControlledWorkItem,
  | 'title'
  | 'nextAction'
  | 'processKey'
  | 'sourceThreadId'
  | 'sourceLabel'
  | 'sourceType'
  | 'isException'
>;

/**
 * Keeps durable task data locale-neutral while presenting system-generated
 * inbox classifier recovery work in the operator's selected language.
 */
export function presentTask(
  task: PresentableTask,
  copy: InboxClassificationCopy,
): { title: string; nextAction: string | null } {
  const isInboxClassificationRecovery =
    task.processKey === 'inbox' &&
    task.sourceType === 'email' &&
    task.isException &&
    Boolean(task.sourceThreadId);

  if (!isInboxClassificationRecovery) {
    return { title: task.title, nextAction: task.nextAction };
  }

  const source = task.sourceLabel?.trim();
  return {
    title: copy.inboxClassificationTitle.replace(
      '{source}',
      source || copy.inboxClassificationUnknownSource,
    ),
    nextAction: copy.inboxClassificationNextAction,
  };
}

/**
 * Durable exception reasons are written as
 * `"<cause>: <message>. Source: <sender>; subject: <subject>."` — the head is a
 * system-level condition (a disabled AI provider, for example) while the tail
 * identifies the individual row.
 */
export function exceptionReasonHead(reason: string): string {
  return reason.replace(/\s*Source:[\s\S]*$/, '').trim();
}

/** The classifier can append a second stop before the per-message source. */
export function isRecordedAiDisabled(reason: string): boolean {
  return exceptionReasonHead(reason).replace(/\.+$/, '') ===
    'provider_error: AI is not enabled for your organization. An administrator must enable it in Settings → AI';
}

/**
 * Heads that occur on more than one task. One organisation-level condition was
 * repeated verbatim on every row and crowded out each task's real next action,
 * so a repeated head is hoisted into a single banner instead (BUG-194).
 */
export function repeatedExceptionHeads(
  items: readonly { exceptionReason?: string | null }[],
): string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const head = exceptionReasonHead(item.exceptionReason?.trim() ?? '');
    if (!head) continue;
    counts.set(head, (counts.get(head) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, occurrences]) => occurrences > 1)
    .map(([head]) => head);
}

/** The reason to keep on the row, or null when a banner already states it. */
export function rowExceptionReason(
  reason: string | null | undefined,
  repeatedHeads: readonly string[],
): string | null {
  const clean = reason?.trim();
  if (!clean) return null;
  return repeatedHeads.includes(exceptionReasonHead(clean)) ? null : clean;
}
