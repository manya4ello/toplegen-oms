import { dict, type Locale } from './i18n';
import {
  presentTask,
  isRecordedAiDisabled,
  repeatedExceptionHeads,
  rowExceptionReason,
} from './task-presentation';

const classifierTask = {
  title: 'Review message from Supplier: Quote 42',
  nextAction:
    'Open the source thread, review the message, then dismiss it as noise, link it, or create an RFQ.',
  processKey: 'inbox',
  sourceThreadId: 'thread-42',
  sourceLabel: 'supplier@example.com — Quote 42',
  sourceType: 'email',
  isException: true,
};

describe('presentTask', () => {
  it.each(['ru', 'en', 'he'] satisfies Locale[])(
    'localizes inbox classifier recovery work for %s without changing its source context',
    (locale) => {
      const copy = dict[locale].pages.myWork;
      const presented = presentTask(classifierTask, copy);

      expect(presented.title).toContain(classifierTask.sourceLabel);
      expect(presented.title).not.toBe(classifierTask.title);
      expect(presented.nextAction).toBe(copy.inboxClassificationNextAction);
      expect(presented.nextAction).not.toBe(classifierTask.nextAction);
    },
  );

  it('preserves user-authored and unrelated task text', () => {
    const task = {
      ...classifierTask,
      processKey: 'sales',
      isException: false,
      title: 'Call the customer',
      nextAction: 'Confirm the delivery date',
    };

    expect(presentTask(task, dict.en.pages.myWork)).toEqual({
      title: task.title,
      nextAction: task.nextAction,
    });
  });
});

describe('BUG-194 repeated exception collapsing', () => {
  const aiDisabled =
    'provider_error: AI is not enabled for your organization. An administrator must enable it in Settings → AI.';

  const items = [
    { exceptionReason: `${aiDisabled} Source: KOVA; subject: Invoice 2448.` },
    { exceptionReason: `${aiDisabled} Source: MTL; subject: Order 2426.` },
    { exceptionReason: 'shipment_blocked: carrier rejected the booking.' },
    { exceptionReason: null },
  ];

  it('recognizes both stored AI-disabled formats without relabeling other provider failures', () => {
    expect(isRecordedAiDisabled(aiDisabled)).toBe(true);
    expect(isRecordedAiDisabled(`${aiDisabled}. Source: example; subject: Quote.`)).toBe(true);
    expect(isRecordedAiDisabled('provider_error: Invalid API key.')).toBe(false);
  });

  it('treats one organisation-level condition on many rows as a single notice', () => {
    expect(repeatedExceptionHeads(items)).toEqual([aiDisabled]);
  });

  it('drops the repeated reason from rows and keeps row-specific ones', () => {
    const heads = repeatedExceptionHeads(items);

    expect(rowExceptionReason(items[0]!.exceptionReason, heads)).toBeNull();
    expect(rowExceptionReason(items[1]!.exceptionReason, heads)).toBeNull();
    expect(rowExceptionReason(items[2]!.exceptionReason, heads)).toBe(
      'shipment_blocked: carrier rejected the booking.',
    );
    expect(rowExceptionReason(items[3]!.exceptionReason, heads)).toBeNull();
  });

  it('keeps a one-off exception on its row instead of hoisting it', () => {
    const single = [{ exceptionReason: `${aiDisabled} Source: KOVA; subject: X.` }];

    expect(repeatedExceptionHeads(single)).toEqual([]);
    expect(rowExceptionReason(single[0]!.exceptionReason, [])).toBe(
      `${aiDisabled} Source: KOVA; subject: X.`,
    );
  });
});
