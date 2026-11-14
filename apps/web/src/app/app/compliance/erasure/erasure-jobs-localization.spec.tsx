import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { useLocale } from '@/components/providers';
import { dict } from '@/lib/i18n';
import Page from './page';
import { ErasureJobsList } from './erasure-jobs-list';
import { ERASURE_JOBS_COPY, ERASURE_DATE_LOCALE, erasureLabel, type ErasureScope, type ErasureStatus } from './erasure-jobs-copy';

jest.mock('next/navigation', () => ({ redirect: jest.fn(), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/api', () => ({ apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'synthetic-token') }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('@/components/providers', () => ({ useLocale: jest.fn() }));
jest.mock('./residual-erasure-panel', () => ({ ResidualErasurePanel: () => <div>Existing residual panel</div> }));

const subject = 'Mixed.Case+ספק@example.invalid';
const baseJob = { id: 'job-synthetic', tenantId: 'tenant-synthetic', targetEmail: subject, status: 'pending' as ErasureStatus, erasureScope: ['auth_user', 'crm_contacts', 'audit_actor', 'email_logs'] as ErasureScope[], requestedBy: 'actor-001', createdAt: '2026-01-20T12:00:00Z', updatedAt: '2026-01-20T12:00:00Z' };

describe.each(['ru', 'en', 'he'] as const)('privacy shell %s', locale => {
  const copy = ERASURE_JOBS_COPY[locale];
  beforeEach(() => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale, t: dict[locale] });
    jest.mocked(useLocale).mockReturnValue({ locale, t: dict[locale] } as ReturnType<typeof useLocale>);
  });
  it('localizes page heading and status totals', async () => {
    jest.mocked(apiFetch).mockImplementation(async path => path === '/users/me/workspace' ? { user: { id: 'actor-001' } } : { items: [] });
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain(copy.title);
    expect(html).toContain(copy.empty);
    for (const value of Object.values(copy.status)) expect(html).toContain(value);
    expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
  });
  it.each(['pending', 'in_progress', 'completed', 'failed'] as const)('labels %s and all scopes including email logs', status => {
    const html = renderToStaticMarkup(<ErasureJobsList items={[{ ...baseJob, status, completedAt: baseJob.updatedAt, errorJson: status === 'failed' ? 'Synthetic diagnostic' : undefined }]} actorId="actor-001" />);
    expect(html).toContain(copy.status[status]);
    for (const value of Object.values(copy.scope)) expect(html).toContain(value);
    expect(html).toContain(`<bdi>${subject}</bdi>`);
    expect(html).toContain(new Date(baseJob.createdAt).toLocaleString(ERASURE_DATE_LOCALE[locale]));
    expect(html.includes('Existing residual panel')).toBe(status !== 'in_progress');
    expect(html.includes(`>${copy.execute}</button>`)).toBe(status === 'pending');
  });
  it('retains the subject and irreversible warning in confirmation', () => {
    expect(copy.confirm(subject)).toContain(subject);
    expect(copy.confirm(subject)).toContain(locale === 'ru' ? 'нельзя отменить' : locale === 'he' ? 'לא ניתן לבטל' : 'cannot be undone');
  });
  it('uses a localized unknown label without inventing a known scope', () => {
    expect(erasureLabel(copy.scope, 'future_scope', copy.unknownScope)).toBe(copy.unknownScope);
    expect(erasureLabel(copy.scope, 'constructor', copy.unknownScope)).toBe(copy.unknownScope);
  });
});
