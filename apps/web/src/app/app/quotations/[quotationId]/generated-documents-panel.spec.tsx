/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import type { GeneratedDocumentSummary } from '@/lib/domain';
import { dict, type Locale } from '@/lib/i18n';
import { GeneratedDocumentsPanel } from './generated-documents-panel';

const user = userEvent.setup({ delay: null });
const copyFor = (locale: Locale) => dict[locale].pages.quotationDetail.documents;

const created: GeneratedDocumentSummary = {
  id: 'document-1', entityType: 'quotation', entityId: 'quotation-1', documentType: 'quotation', language: 'en', version: 2,
  title: 'Q-15 PDF', sendStatus: 'created', sentAt: null, createdByLogin: 'sales.manager', createdAt: '2026-07-14T12:15:00.000Z',
  sourceRevisionId: 'revision-2', sourceRevisionNo: 2, artifactSha256: 'a'.repeat(64), artifactSize: 128,
};
const sent: GeneratedDocumentSummary = { ...created, id: 'document-2', title: 'Q-15 sent', sendStatus: 'sent', sentAt: '2026-07-14T13:30:00.000Z' };

function renderPanel(locale: Locale, options: { docs?: GeneratedDocumentSummary[]; canGenerate?: boolean } = {}) {
  return render(
    <GeneratedDocumentsPanel
      quotationId="quotation-1"
      initialDocuments={options.docs ?? [created]}
      locale={locale}
      copy={copyFor(locale)}
      canGenerate={options.canGenerate ?? true}
    />,
  );
}

describe('generated documents list', () => {
  it('shows each document with its status, download and print links, and the time only a sent one was sent', () => {
    const copy = copyFor('en');
    renderPanel('en', { docs: [created, sent] });

    expect(screen.getByText('Q-15 PDF')).toBeTruthy();
    const card = (title: string) => within(screen.getByText(title).parentElement as HTMLElement);
    expect(card('Q-15 PDF').getByText(copy.statusCreated)).toBeTruthy();
    expect(card('Q-15 sent').getByText(copy.statusSent)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: copy.downloadPdf }).map((a) => a.getAttribute('href'))).toEqual([
      '/api/document-generation/document-1/pdf',
      '/api/document-generation/document-2/pdf',
    ]);
    expect(screen.getAllByRole('link', { name: copy.openPrint })).toHaveLength(2);
    expect(screen.getAllByText(new RegExp(`^${copy.sentAt}:`))).toHaveLength(1);
  });

  it('offers only the print view for a document that has no stored PDF', () => {
    const copy = copyFor('en');
    renderPanel('en', { docs: [{ ...created, artifactSha256: null }] });

    expect(screen.queryByRole('link', { name: copy.downloadPdf })).toBeNull();
    expect(screen.getByRole('link', { name: copy.openPrint })).toBeTruthy();
  });

  it('says so when nothing was generated yet', () => {
    renderPanel('en', { docs: [] });

    expect(screen.getByText(copyFor('en').empty)).toBeTruthy();
  });

  it.each([
    ['en', 'ltr', /14\/07\/2026/],
    ['ru', 'ltr', /14\.07\.2026/],
    ['he', 'rtl', /14\.7\.2026/],
  ] as const)('%s: reads %s and writes the creation date for that language', (locale, direction, date) => {
    const { container } = renderPanel(locale);

    expect(container.querySelector('article')?.getAttribute('dir')).toBe(direction);
    expect(container.textContent).toMatch(date);
  });
});

describe('who can generate documents', () => {
  it.each(['ru', 'en', 'he'] as const)('%s: someone without permission still reads and downloads documents, but sees no generate button', (locale) => {
    const copy = copyFor(locale);
    renderPanel(locale, { canGenerate: false });

    expect(screen.getByText('Q-15 PDF')).toBeTruthy();
    expect(screen.getByRole('link', { name: copy.downloadPdf })).toBeTruthy();
    expect(screen.getByRole('link', { name: copy.openPrint })).toBeTruthy();
    expect(screen.queryByRole('button', { name: new RegExp(copy.generate) })).toBeNull();
  });

  it.each([
    ['manager', true],
    ['approver', false],
    ['viewer', false],
  ] as const)('a %s is never offered a generic "mark as sent"', (_role, canGenerate) => {
    const copy = copyFor('en');
    const { container } = renderPanel('en', { canGenerate });

    expect(screen.queryByText(copy.markSent)).toBeNull();
    expect(container.innerHTML).not.toContain('mark-sent');
  });
});

describe('when generating a document fails', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  async function generateQuotation(locale: Locale, outcome: () => Promise<Response>) {
    const fetcher = jest.fn(outcome);
    global.fetch = fetcher as never;
    const copy = copyFor(locale);
    renderPanel(locale, { docs: [] });
    await user.click(screen.getByRole('button', { name: new RegExp(copy.generate) }));
    await user.click(screen.getByRole('button', { name: new RegExp(`^${copy.quotation} · ${copy.languageRu}`) }));
    return fetcher;
  }

  it.each(['ru', 'he'] as const)('%s: a refused request shows the localized message, not the backend English', async (locale) => {
    const fetcher = await generateQuotation(locale, async () => jsonResponse({ message: 'Backend English maintenance' }, 503));

    expect((await screen.findByRole('alert')).textContent).toBe(copyFor(locale).generationFailed);
    expect(fetcher).toHaveBeenCalledWith(
      '/api/document-generation/entity/quotation/quotation-1/generate',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ documentType: 'quotation', language: 'ru' }) }),
    );
  });

  it.each(['ru', 'he'] as const)('%s: a lost connection shows the localized network message', async (locale) => {
    await generateQuotation(locale, async () => { throw new TypeError('network lost'); });

    expect((await screen.findByRole('alert')).textContent).toBe(copyFor(locale).networkError);
  });
});
