/** @jest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { AI_DRAFT_COPY } from './ai-email-draft-copy';
import { AiEmailDraftControls } from './ai-email-draft-controls';

let mockLocale: 'ru' | 'en' = 'ru';
jest.mock('./providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));

// jsdom has no AbortSignal.timeout, which the draft request uses.
Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: () => new AbortController().signal });
const user = userEvent.setup({ delay: null });

describe('AI draft controls', () => {
  afterEach(() => {
    mockLocale = 'ru';
  });

  it('requires recipient language rather than silently assuming UI language', () => {
    render(<AiEmailDraftControls source={{ entityType: 'rfq', entityId: 'synthetic' }} recipient="operator@example.test" senderIdentityId="sender" subject="" body="" onApply={() => { throw new Error('No implicit apply'); }} />);
    expect(screen.getByText('Выберите язык')).toBeTruthy();
    expect(document.body.textContent).toContain('Цены и внутренние заметки не включены');
    expect((screen.getByRole('button', { name: /Создать черновик|Готовим черновик/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('Применить текст')).toBeNull();
  });
});

describe('AI draft controls behaviour', () => {
  const c = AI_DRAFT_COPY.en;
  const source = { entityType: 'rfq' as const, entityId: 'rfq-1' };
  const baseProps = { source, recipient: ' buyer@example.test ', senderIdentityId: 'google:organization-sales', subject: 'Subject', body: 'Typed by hand', onApply: jest.fn() };
  const draft = {
    subject: 'Drafted subject', body: 'Drafted body', threadId: '11111111-1111-4111-8111-111111111111', contextTruncated: false, estimatedCostUsd: null,
    source: { ...source, fingerprint: 'a'.repeat(64) },
  };
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockLocale = 'en';
    baseProps.onApply = jest.fn();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  /** A fetch whose answer the test releases by hand. */
  function held(answer: () => Response | Promise<Response> = () => jsonResponse(draft, 201)) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetcher = jest.fn().mockImplementation(async () => { await gate; return answer(); });
    global.fetch = fetcher as never;
    return { fetcher, release: () => act(async () => { release(); await gate; }) };
  }
  const immediate = (answer: () => Response | Promise<Response>) => {
    const fetcher = jest.fn().mockImplementation(async () => answer());
    global.fetch = fetcher as never;
    return fetcher;
  };

  const chooseEnglish = () => user.selectOptions(screen.getByLabelText(c.language), 'en');
  async function open(props: Record<string, unknown> = {}) {
    const view = render(<AiEmailDraftControls {...baseProps} {...props} />);
    await chooseEnglish();
    return view;
  }
  const create = () => screen.getByRole('button', { name: new RegExp(`^(${c.generate}|${c.busy})$`) }) as HTMLButtonElement;
  const apply = () => screen.getByRole('button', { name: c.apply }) as HTMLButtonElement;
  const noApply = () => expect(screen.queryByRole('button', { name: c.apply })).toBeNull();

  it('creates the draft with exactly what the screen shows, applies it only on request, and sends nothing', async () => {
    const fetcher = immediate(() => jsonResponse(draft, 201));
    await open();
    await user.click(create());

    expect(await screen.findByText(c.saved)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/communication/ai-email-draft');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      entityType: 'rfq', entityId: 'rfq-1', recipient: 'buyer@example.test', senderIdentityId: 'google:organization-sales',
      lang: 'en', intent: 'reply', tone: 'neutral', persona: 'sales',
    });
    expect(baseProps.onApply).not.toHaveBeenCalled();

    await user.click(apply());
    expect(baseProps.onApply).toHaveBeenCalledTimes(1);
    expect(baseProps.onApply).toHaveBeenCalledWith('Drafted subject', 'Drafted body');
    noApply();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not start without a recipient language, a recipient and a sender', async () => {
    const fetcher = immediate(() => jsonResponse(draft, 201));
    const view = render(<AiEmailDraftControls {...baseProps} />);
    expect(create().disabled).toBe(true);
    await chooseEnglish();
    expect(create().disabled).toBe(false);
    view.rerender(<AiEmailDraftControls {...baseProps} recipient="   " />);
    expect(create().disabled).toBe(true);
    view.rerender(<AiEmailDraftControls {...baseProps} senderIdentityId="" />);
    expect(create().disabled).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('ignores a second click while a draft is being prepared', async () => {
    const { fetcher, release } = held();
    await open();
    await user.click(create());
    await user.click(create());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(create().disabled).toBe(true);
    expect(create().textContent).toBe(c.busy);
    await release();
  });

  it('keeps a draft that arrives after the message was edited from being applied over the user text', async () => {
    const { release } = held();
    const view = await open();
    await user.click(create());
    view.rerender(<AiEmailDraftControls {...baseProps} body="Manual edit made while waiting" />);
    await release();

    expect((await screen.findByRole('alert')).textContent).toContain(c.stale);
    expect(apply().disabled).toBe(true);
    await user.click(apply());
    expect(baseProps.onApply).not.toHaveBeenCalled();
  });

  it.each([
    ['recipient', { recipient: 'someone-else@example.test' }],
    ['sender', { senderIdentityId: 'google:organization-other' }],
    ['subject', { subject: 'Edited subject' }],
  ])('a changed %s while the draft is held makes it stale', async (_name, patch) => {
    const { release } = held();
    const view = await open();
    await user.click(create());
    view.rerender(<AiEmailDraftControls {...baseProps} {...patch} />);
    await release();

    expect((await screen.findByRole('alert')).textContent).toContain(c.stale);
    expect(apply().disabled).toBe(true);
    expect(baseProps.onApply).not.toHaveBeenCalled();
  });

  it('a changed tone while the draft is held makes it stale', async () => {
    const { release } = held();
    await open();
    await user.click(create());
    await user.selectOptions(screen.getByLabelText(c.tone), 'friendly');
    await release();

    expect((await screen.findByRole('alert')).textContent).toContain(c.stale);
    expect(apply().disabled).toBe(true);
  });

  it('a draft that comes back after the composer was closed is discarded, and a reopened composer starts empty', async () => {
    const { fetcher, release } = held();
    const view = await open();
    await user.click(create());
    view.unmount();
    await release();

    render(<AiEmailDraftControls {...baseProps} />);
    noApply();
    expect(document.body.textContent).not.toContain('Drafted body');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(baseProps.onApply).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty success body', () => jsonResponse({}, 200), c.unknown],
    ['a provider timeout', () => jsonResponse({ code: 'AI_DRAFT_TIMEOUT', generationMayHaveBeenCharged: true }, 503), c.unknown],
    ['a lost connection', () => Promise.reject(new TypeError('network down')), c.unknown],
    ['an unreachable provider', () => jsonResponse({ code: 'AI_DRAFT_PROVIDER_UNAVAILABLE' }, 503), c.auth],
    ['a rate limit', () => jsonResponse({ code: 'AI_DRAFT_RATE_LIMITED' }, 429), c.rate],
    ['a refused permission', () => jsonResponse({}, 403), c.denied],
  ])('%s is reported as such, offers no apply, and is never retried on its own', async (_name, answer, message) => {
    const fetcher = immediate(answer);
    await open();
    await user.click(create());

    expect((await screen.findByRole('alert')).textContent).toContain(message);
    noApply();
    expect(fetcher).toHaveBeenCalledTimes(1);

    await user.click(create());
    expect(fetcher).toHaveBeenCalledTimes(2); // only because the user asked again
  });

  it('refuses a draft that was made for a different quotation revision or source', async () => {
    immediate(() => jsonResponse({ ...draft, source: { ...draft.source, entityId: 'other-rfq' } }, 201));
    await open();
    await user.click(create());

    expect((await screen.findByRole('alert')).textContent).toContain(c.unknown);
    noApply();
  });
});
