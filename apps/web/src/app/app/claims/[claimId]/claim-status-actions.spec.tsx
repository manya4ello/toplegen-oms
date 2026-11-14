import { renderToStaticMarkup } from 'react-dom/server';
import { CLAIM_STATUS_ACTION_COPY } from '@/lib/i18n';
import { ClaimStatusActions, claimActionReadbackMessage, claimActionRequest, claimActionsFor } from './claim-status-actions';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const claim = {
  id: '11111111-1111-4111-8111-111111111111',
  status: 'open' as const,
  updatedAt: '2026-10-13T09:00:00.000Z',
};

describe('claim status actions', () => {
  it.each(['ru', 'en', 'he'] as const)('shows only legal open-state actions in %s', (locale) => {
    const html = renderToStaticMarkup(<ClaimStatusActions claim={claim} locale={locale} canWrite />);
    expect(html).toContain(CLAIM_STATUS_ACTION_COPY[locale].review);
    expect(html).toContain(CLAIM_STATUS_ACTION_COPY[locale].reject);
    expect(html).not.toContain(CLAIM_STATUS_ACTION_COPY[locale].accept);
    expect(html).not.toContain(CLAIM_STATUS_ACTION_COPY[locale].resolve);
  });

  it('hides action controls for a reader and a resolved claim', () => {
    expect(renderToStaticMarkup(<ClaimStatusActions claim={claim} locale="en" canWrite={false} />)).toBe('');
    expect(renderToStaticMarkup(<ClaimStatusActions claim={{ ...claim, status: 'resolved' }} locale="en" canWrite />)).toBe('');
  });

  it('maps the persisted status graph to existing POST actions', () => {
    expect(claimActionsFor('open')).toEqual(['review', 'reject']);
    expect(claimActionsFor('under_review')).toEqual(['accept', 'reject']);
    expect(claimActionsFor('accepted')).toEqual(['resolve']);
    expect(claimActionsFor('rejected')).toEqual(['resolve']);
    expect(claimActionsFor('resolved')).toEqual([]);
  });

  it('sends a versioned decision with no inventory return and closes through /close', () => {
    expect(claimActionRequest('reject', 'Wrong item', claim.updatedAt)).toEqual({
      route: 'resolve', target: 'rejected',
      body: { decision: 'rejected', resolutionNote: 'Wrong item',
        postInventoryReturn: false, expectedUpdatedAt: claim.updatedAt },
    });
    expect(claimActionRequest('resolve', 'Customer notified', claim.updatedAt)).toEqual({
      route: 'close', target: 'resolved',
      body: { resolutionNote: 'Customer notified', expectedUpdatedAt: claim.updatedAt },
    });
  });

  it.each(['ru', 'en', 'he'] as const)(
    'does not claim our failed request succeeded when another writer reaches the same target in %s',
    (locale) => {
      const target = claimActionRequest('reject', 'Our reason', claim.updatedAt).target;
      const message = claimActionReadbackMessage(target, locale);
      expect(message).toContain(CLAIM_STATUS_ACTION_COPY[locale].readBack);
      expect(message).toContain(CLAIM_STATUS_ACTION_COPY[locale].status.rejected);
      expect(message).toContain(CLAIM_STATUS_ACTION_COPY[locale].checkTimeline);
      expect(message).not.toContain(CLAIM_STATUS_ACTION_COPY[locale].saved);
    },
  );
});
