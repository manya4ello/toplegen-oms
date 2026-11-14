import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch, ApiError } from '@/lib/api';
import Page from './page';
import { RetentionPolicyTable } from './retention-policy-table';
import { retentionCopy } from './retention-copy';
jest.mock('next/navigation', () => ({ redirect: () => { throw new Error('LOGIN'); } }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'synthetic' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: async () => ({ locale: 'en' }) }));
jest.mock('../erasure/residual-erasure-panel', () => ({ ResidualErasurePanel: () => <div>Explicit selective review</div> }));
const catalog = { policyVersion: '2026-10-22/v1', categories: [{ id: 'protected_business_evidence', action: 'preserve', event: 'annual_policy_review', period: { unit: 'calendar_months', value: 12 } }] };
it.each(['en', 'ru', 'he'] as const)('shows preserved evidence and separate review in %s without auto-activation', locale => {
  const html = renderToStaticMarkup(<RetentionPolicyTable catalog={catalog} actorId="synthetic" initialMode="preview_only" locale={locale} />);
  expect(html).toContain(retentionCopy[locale].annual); expect(html).toContain(retentionCopy[locale].preview);
  expect(html).not.toContain('checked=""'); expect(html).not.toContain('Explicit selective review');
});
it.each([403, 500])('does not render failed %s as empty candidates', async status => {
  jest.mocked(apiFetch).mockRejectedValue(new ApiError('sensitive upstream text', status));
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain(status === 403 ? retentionCopy.en.denied : retentionCopy.en.failed);
  expect(html).not.toContain(retentionCopy.en.empty); expect(html).not.toContain('sensitive upstream text');
});
