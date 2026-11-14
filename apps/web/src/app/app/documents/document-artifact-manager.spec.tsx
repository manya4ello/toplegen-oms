import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentArtifactManager, canFinishArtifactRecovery, type ArtifactPending } from './document-artifact-manager';
import { artifactText } from '@/lib/i18n';
let mockLocale: 'en' | 'ru' | 'he' = 'en';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }));

// Interactive consent/recovery/role-loss cases are exercised by the actual
// production-web browser suite. This project intentionally has no DOM test library.
describe('publication surface before authenticated metadata', () => {
  it.each(['en', 'ru', 'he'] as const)('renders accessible localized shell without exposing data or write controls in %s', locale => {
    mockLocale = locale;
    const fetchBefore = global.fetch;
    const fetchMock = jest.fn(); global.fetch = fetchMock;
    try {
      const html = renderToStaticMarkup(<DocumentArtifactManager />);
      expect(html).toContain(artifactText[locale].title);
      expect(html).toContain(artifactText[locale].intro);
      expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
      expect(html).toContain('aria-labelledby="artifact-title"');
      expect(html).not.toContain('type="checkbox"');
      expect(html).not.toContain('artifact-review');
      expect(html).not.toContain('sourceFingerprint');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { global.fetch = fetchBefore; }
  });
});

const pending: ArtifactPending = { kind: 'fiscal_document', id: 'source', action: 'confirm', body: { operationId: 'original-uuid', expectedRevision: 4, sourceUpdatedAt: '2026-10-23T00:00:00.000Z', sourceFingerprint: 'fingerprint', confirmed: true } };
const current = { revision: 4, operationId: 'previous-operation' } as import('@/lib/domain').DocumentArtifactState;
it('retains unknown UUID across failed GET and unchanged revision after reload', () => {
  const restored = JSON.parse(JSON.stringify(pending)) as ArtifactPending;
  expect(canFinishArtifactRecovery(restored, null, false)).toBe(false);
  expect(canFinishArtifactRecovery(restored, current, false)).toBe(false);
  expect(canFinishArtifactRecovery(restored, current, true)).toBe(false);
  expect(restored.body.operationId).toBe('original-uuid');
});
it('finishes only current/superseded operation or observed rejection followed by current GET', () => {
  expect(canFinishArtifactRecovery(pending, { ...current, operationId: 'original-uuid' }, true)).toBe(true);
  expect(canFinishArtifactRecovery(pending, { ...current, revision: 5 }, true)).toBe(true);
  const rejected = { ...pending, knownRejection: 409 };
  expect(canFinishArtifactRecovery(rejected, current, false)).toBe(false);
  expect(canFinishArtifactRecovery(rejected, current, true)).toBe(true);
  expect(canFinishArtifactRecovery({ ...pending, knownRejection: 503 }, current, true)).toBe(false);
});
