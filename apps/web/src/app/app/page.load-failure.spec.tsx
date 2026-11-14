import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '@/lib/api';
import { dashboardLoadOutcome, PartialLoadNotice } from './dashboard-presentation';

// Risk: a server failure on the dashboard passes for real zeros and empty lists.

describe('Dashboard block that failed to load', () => {
  it.each([403, 404])('is simply hidden for a role that cannot see it (%s)', (status) => {
    expect(dashboardLoadOutcome(new ApiError('no', status))).toBe('hidden');
  });

  it.each([500, 502, 409, 429])('is reported as a failed load on %s, not shown as zeros', (status) => {
    expect(dashboardLoadOutcome(new ApiError('boom', status))).toBe('failed');
  });

  it('leaves an expired session and non-API errors to the normal handlers', () => {
    expect(dashboardLoadOutcome(new ApiError('expired', 401))).toBe('rethrow');
    expect(dashboardLoadOutcome(new TypeError('fetch failed'))).toBe('rethrow');
  });

  it('announces the failure to assistive technology', () => {
    const html = renderToStaticMarkup(<PartialLoadNotice label="Some data failed to load" />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Some data failed to load');
  });
});
