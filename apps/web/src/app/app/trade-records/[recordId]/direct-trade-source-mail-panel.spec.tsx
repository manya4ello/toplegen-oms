import { renderToStaticMarkup } from 'react-dom/server';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { DirectTradeSourceMailFields, emptySourceMail, sourceMailRequest, validSourceMail } from '../direct-trade-source-mail-fields';
import { DirectTradeSourceMailPanel } from './direct-trade-source-mail-panel';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const record = { id: 'fd985ace-2662-4d77-baa3-f53476ddd4a0', updatedAt: '2026-12-02T15:12:00.000Z' } as DirectTradeRecordItem;
const qualified = { kind: 'provider', provider: 'gmail', mailbox: 'source@example.test', externalId: '1800000000000abc' } as const;

it('uses provider qualification and keeps the Inbox field namespace separate', () => {
  const form = { ...emptySourceMail, kind: 'gmail' as const, mailbox: qualified.mailbox, externalId: qualified.externalId };
  expect(sourceMailRequest(form)).toEqual(qualified);
  const html = renderToStaticMarkup(<DirectTradeSourceMailFields value={form} onChange={() => {}} />);
  expect(html).toContain('source-mail-mailbox');
  expect(html).toContain('16-character hexadecimal Gmail message ID');
  expect(html).not.toContain('source-mail-thread-id');
});

it('shows saved opaque evidence without fabricating an Inbox link', () => {
  const html = renderToStaticMarkup(<DirectTradeSourceMailPanel record={{ ...record, sourceMail: qualified }} canEdit={true} />);
  expect(html).toContain(qualified.mailbox);
  expect(html).toContain('No accessible Inbox match');
  expect(html).not.toContain('source-mail-inbox-link');
  expect(html).not.toContain('source-mail-add');
});

it('renders the authorized Inbox URL and hides editing for a read-only viewer', () => {
  const threadId = '2b0d313d-e7fd-4ee7-a113-74e83a2c64ca';
  const inboxHref = `/app/inbox/${threadId}`;
  const html = renderToStaticMarkup(<DirectTradeSourceMailPanel record={{ ...record, sourceMail: { kind: 'inbox', threadId, inboxHref } }} canEdit={false} />);
  expect(html).toContain(`href="${inboxHref}"`);
  expect(html).not.toContain('source-mail-add');
  const blank = renderToStaticMarkup(<DirectTradeSourceMailPanel record={record} canEdit={false} />);
  expect(blank).not.toContain('source-mail-add');
  expect(blank).not.toContain('source-mail-inbox-link');
});

it('validates full mailbox addresses and real provider identifiers before either form sends them', () => {
  for (const source of [
    { ...qualified, mailbox: 'orders&returns+log@example.test' },
    { ...qualified, provider: 'microsoft', externalId: 'AAMkAGI2T__i2_90mAzZYkRklFZujQ1c+Vh5M0-I7jMfsZl4NDL0eA==' },
    { ...qualified, provider: 'imap', externalId: 'INBOX:4294967295:76' },
  ] as const) expect(validSourceMail(source)).toBe(true);
  for (const source of [
    { ...qualified, mailbox: 'orders..log@example.test' },
    { ...qualified, externalId: '18abc' },
    { ...qualified, provider: 'microsoft', externalId: 'not an identifier' },
    { ...qualified, provider: 'imap', externalId: 'INBOX:4294967296:76' },
  ] as const) expect(validSourceMail(source)).toBe(false);
});
