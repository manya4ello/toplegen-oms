/** @jest-environment jsdom */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { AI_DRAFT_COPY } from './ai-email-draft-copy';
import { ComposeEmailButton } from './compose-email-button';

jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

// jsdom has no AbortSignal.timeout, which the draft request uses.
Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: () => new AbortController().signal });
const user = userEvent.setup({ delay: null });

const c = AI_DRAFT_COPY.en;
const draft = {
  subject: 'Drafted subject', body: 'Drafted body', threadId: '11111111-1111-4111-8111-111111111111', contextTruncated: false, estimatedCostUsd: null,
  source: { entityType: 'rfq', entityId: 'rfq-1', fingerprint: 'a'.repeat(64) },
};
const identity = { id: 'google:organization-sales', fromEmail: 'sales@northwind-supply.example', displayName: 'Delta sales', ready: true };

describe('RFQ email composer with an AI draft', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  async function open(draftAnswer: () => Promise<Response> | Response = () => jsonResponse(draft, 201)) {
    const fetcher = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/communication/email-identities')) return jsonResponse({ items: [identity] });
      if (url === '/api/communication/ai-email-draft') return draftAnswer();
      throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetcher as never;
    render(<ComposeEmailButton entityType="rfq" entityId="rfq-1" entityRef="RFQ-1" defaultTo="" />);
    await user.click(screen.getByRole('button', { name: /Email/ }));
    await user.type(screen.getByLabelText('To'), 'buyer@example.test');
    await user.selectOptions(await screen.findByLabelText(/^Sender/), identity.id);
    await user.selectOptions(screen.getByLabelText(c.language), 'en');
    return fetcher;
  }
  const message = () => screen.getByLabelText(/^Message/) as HTMLTextAreaElement;
  const subject = () => screen.getByLabelText(/^Subject/) as HTMLInputElement;
  const create = () => screen.getByRole('button', { name: new RegExp(`^(${c.generate}|${c.busy})$`) }) as HTMLButtonElement;
  const apply = () => screen.getByRole('button', { name: c.apply }) as HTMLButtonElement;

  it('puts the draft into subject and message only when the user applies it, and sends nothing', async () => {
    const fetcher = await open();
    await user.click(create());

    expect(await screen.findByText(c.saved)).toBeTruthy();
    expect(message().value).toBe('');
    expect(subject().value).toBe('Re: RFQ-1');
    expect(fetcher.mock.calls.map(([url]) => url).filter((url) => !String(url).endsWith('/communication/email-identities'))).toEqual(['/api/communication/ai-email-draft']);

    await user.click(apply());
    expect(message().value).toBe('Drafted body');
    expect(subject().value).toBe('Drafted subject');
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('compose-email'))).toBe(false);
    expect(screen.queryByText('Email sent.')).toBeNull();
  });

  it('keeps what the user typed when a draft arrives late and refuses to apply over it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await open(async () => { await gate; return jsonResponse(draft, 201); });

    await user.click(create());
    await user.type(message(), 'Typed by hand');
    await act(async () => { release(); await gate; });

    expect((await screen.findByRole('alert')).textContent).toContain(c.stale);
    expect(apply().disabled).toBe(true);
    await user.click(apply());
    expect(message().value).toBe('Typed by hand');
  });

  it('closing and reopening the composer drops the held draft', async () => {
    await open();
    await user.click(create());
    await screen.findByRole('button', { name: c.apply });

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: /Email/ }));

    expect(screen.queryByRole('button', { name: c.apply })).toBeNull();
    expect(message().value).toBe('');
  });

  it('never keeps the recipient or the message text in browser storage while a draft is created, applied and edited', async () => {
    await open();
    await user.click(create());
    await user.click(await screen.findByRole('button', { name: c.apply }));
    await user.type(message(), ' plus a manual edit');
    expect(message().value).toBe('Drafted body plus a manual edit');

    const stored = [window.localStorage, window.sessionStorage].flatMap((storage) =>
      Array.from({ length: storage.length }, (_, index) => `${storage.key(index)}=${storage.getItem(storage.key(index) as string)}`),
    ).join('\n');
    for (const secret of ['buyer@example.test', 'Drafted body', 'Drafted subject', 'plus a manual edit']) expect(stored).not.toContain(secret);
  });
});
