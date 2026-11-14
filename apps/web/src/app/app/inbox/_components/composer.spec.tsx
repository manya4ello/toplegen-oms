import { renderToStaticMarkup } from 'react-dom/server';
import { dict, getDir } from '@/lib/i18n';
import { Composer } from './composer';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const communication = {
  drafts: [
    {
      id: '10000000-0000-4000-8000-000000000001',
      bodyText: 'Prepared operational reply',
      channel: 'email',
      state: 'approval_required',
      riskLevel: 'normal',
      autonomyMode: 'approval_required',
      revision: 2,
      preparerType: 'ai_assistant',
      preparerLogin: 'communication-assistant',
      editorLogin: 'sales@example.test',
      approverLogin: null,
      approvedAt: null,
      createdAt: '2026-07-15T00:00:00.000Z',
    },
  ],
  transports: [
    {
      id: '20000000-0000-4000-8000-000000000001',
      channel: 'email',
      connectorId: 'email-1',
      externalThreadRef: 'buyer@example.test',
      label: 'Buyer email',
      isActive: true,
      disabledAt: null,
    },
    {
      id: '20000000-0000-4000-8000-000000000002',
      channel: 'telegram',
      connectorId: 'telegram-1',
      externalThreadRef: '123456',
      label: 'Buyer Telegram',
      isActive: false,
      disabledAt: '2026-07-14T00:00:00.000Z',
    },
  ],
  deliveryAttempts: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      messageId: '40000000-0000-4000-8000-000000000001',
      attemptNo: 1,
      retryCount: 0,
      status: 'outcome_unknown',
      channel: 'telegram',
      recipient: '123456',
      senderIdentityId: 'telegram:identity:v1',
      providerMessageId: null,
      failureCode: 'PROVIDER_TIMEOUT',
      failureDetail: 'Provider result unknown',
      createdAt: '2026-07-15T00:00:00.000Z',
      finishedAt: '2026-07-15T00:00:05.000Z',
    },
  ],
};

describe('Inbox Composer operational communication states', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'renders exact approval, transport history and unknown delivery in %s',
    (locale) => {
      const copy = dict[locale].pages.inbox.composer;
      const html = renderToStaticMarkup(
        <Composer
          threadId="50000000-0000-4000-8000-000000000001"
          threadSourceType="email"
          lang={locale}
          communication={communication}
          canApprove
        />,
      );

      expect(html).toContain(`dir="${getDir(locale)}"`);
      expect(html).toContain(copy.approvalRequired);
      expect(html).toContain(copy.approveExactDraft);
      expect(html).toContain(copy.outcomeUnknown);
      expect(html).toContain('buyer@example.test');
      expect(html).toContain('Telegram');
      expect(html).not.toContain('WhatsApp');
    },
  );

  it('does not expose the approval action without permission', () => {
    const copy = dict.en.pages.inbox.composer;
    const html = renderToStaticMarkup(
      <Composer
        threadId="50000000-0000-4000-8000-000000000001"
        threadSourceType="email"
        lang="en"
        communication={communication}
        canApprove={false}
      />,
    );

    expect(html).toContain(copy.saveForApproval);
    expect(html).not.toContain(copy.approveExactDraft);
  });
});
