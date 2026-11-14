import { renderToStaticMarkup } from 'react-dom/server';
import { dict } from '@/lib/i18n';
import {
  classifyOutcomeError,
  ThreadOutcomePanel,
} from './thread-outcome-panel';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), refresh: jest.fn() }),
}));

describe('ThreadOutcomePanel', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'states the local-only mailbox boundary and direct outcomes in %s',
    (locale) => {
      const copy = dict[locale].pages.inbox.outcome;
      const html = renderToStaticMarkup(
        <ThreadOutcomePanel
          threadId="thread-1"
          version="2026-08-15T00:00:00.000Z"
          linkedEntityType="task"
          linkedEntityId="task-1"
          canWrite
          nextHref="/app/inbox?thread=thread-2"
          currentHref="/app/inbox?thread=thread-1"
          copy={copy}
          instance="wide"
        />,
      );

      expect(html).toContain(copy.heading);
      expect(html).toContain(copy.reply);
      expect(html).toContain(copy.linkWork);
      expect(html).toContain(copy.noAction);
      expect(html).toContain(copy.toplegenOnly);
      expect(html).toContain('/app/my-tasks/task-1');
    },
  );

  it('maps protected and stale conflicts without treating them as success', () => {
    expect(
      classifyOutcomeError(409, {
        code: 'INBOX_OUTCOME_PROTECTED_DEPENDENCY',
      }),
    ).toBe('protected');
    expect(
      classifyOutcomeError(409, { code: 'INBOX_OUTCOME_VERSION_CONFLICT' }),
    ).toBe('stale');
    expect(classifyOutcomeError(503, {})).toBe('failed');
  });

  it('uses the durable capture task even when the mutable business link points elsewhere', () => {
    const html = renderToStaticMarkup(
      <ThreadOutcomePanel
        threadId="thread-1"
        version="2026-08-15T00:00:00.000Z"
        linkedEntityType="rfq"
        linkedEntityId="rfq-1"
        controlledTaskId="task-from-capture"
        canWrite
        nextHref="/app/inbox"
        currentHref="/app/inbox?thread=thread-1"
        copy={dict.en.pages.inbox.outcome}
        instance="wide"
      />,
    );

    expect(html).toContain('/app/my-tasks/task-from-capture');
    expect(html).not.toContain('/app/my-tasks/rfq-1');
  });
});
