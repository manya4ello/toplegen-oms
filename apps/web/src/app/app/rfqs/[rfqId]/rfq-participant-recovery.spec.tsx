/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { RfqParticipantCorrection } from './rfq-participant-correction';

installBrowserShims();

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
beforeEach(() => refresh.mockClear());

it('retains the exact operation and participant version across pending, timeout and page remount', async () => {
  const staff = userEvent.setup({ delay: null });
  const op: Array<{ key: string; body: unknown }> = [];
  const previousFetch = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/impact')) return jsonResponse({
      participantsVersion: 12, routingSnapshotUnchanged: true, portalRequesterEffect: 'hide_live_rfq',
      quotations: { status: 'available', draft: 0, issued: 1, unissued: 0 },
      salesOrders: { status: 'permission_required' },
    });
    if (path.startsWith('/api/proxy/companies?')) return jsonResponse({
      total: 1, items: [{ id: 'company-123', displayName: 'Fixture matched buyer', taxId: 'TAX-FIX', isActive: true }],
    });
    if (init?.method !== 'PATCH') throw new Error(`Unexpected request ${path}`);
    op.push({ key: (init.headers as Record<string, string> | undefined)?.['Idempotency-Key'] ?? '', body: JSON.parse(String(init.body)) });
    if (op.length === 1) return jsonResponse({ code: 'IDEMPOTENCY_KEY_IN_PROGRESS' }, 409);
    if (op.length === 2) throw new TypeError('Connection lost');
    return jsonResponse({ rfq: { id: 'fixture-rfq', participantsVersion: 13,
      requesterCompanyId: 'company-123', requesterCompanyName: 'Fixture matched buyer',
      endCustomerCompanyId: null, endCustomerCompanyName: null } }, 200);
  }) as typeof fetch;
  const form = <RfqParticipantCorrection
    rfqId="fixture-rfq" actorScope="fixture-staff"
    requester={{ id: 'old-company', name: 'Previous requester' }}
    endCustomer={{ id: null, name: null }} version={12} canEdit canReadCompanies
  />;
  try {
    const first = render(form);
    await staff.click(await screen.findByRole('button', { name: 'Change requester' }));
    await staff.type(await screen.findByLabelText('Exact tax ID'), 'TAX-FIX');
    await staff.click(screen.getByRole('button', { name: 'Find CRM cards' }));
    await staff.click(await screen.findByRole('radio', { name: /Fixture matched buyer/ }));
    await staff.type(screen.getByLabelText('Correction reason'), 'Verified the official buying company.');
    await staff.click(screen.getByRole('button', { name: 'Save correction' }));
    expect(await screen.findByText(/correction is still in progress/)).toBeTruthy();
    await staff.click(screen.getByRole('button', { name: 'Retry same correction' }));
    expect(await screen.findByText(/result is unknown/)).toBeTruthy();
    first.unmount();

    render(form);
    await staff.click(await screen.findByRole('button', { name: 'Retry same correction' }));
    expect(await screen.findByText('Correction saved.')).toBeTruthy();
    expect((await screen.findByRole('link', { name: 'Fixture matched buyer' })).getAttribute('href')).toBe('/app/companies/company-123');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(op).toHaveLength(3);
    expect(op[0]).toEqual({
      key: expect.any(String),
      body: { role: 'requester', companyId: 'company-123', taxId: 'TAX-FIX', reason: 'Verified the official buying company.', expectedVersion: 12 },
    });
    expect(op[0]?.key).not.toBe('');
    expect(op[1]).toEqual(op[0]);
    expect(op[2]).toEqual(op[0]);
    expect(sessionStorage.getItem('rfq-participant-correction:fixture-staff:fixture-rfq')).toBeNull();
  } finally {
    global.fetch = previousFetch;
    sessionStorage.clear();
  }
});

it('shows both parties from successive confirmations and ignores out-of-order props', async () => {
  const staff = userEvent.setup({ delay: null });
  const original = { id: 'original', name: 'Original requester' };
  const confirmedBuyer = { id: 'verified-buyer', name: 'Verified buyer in the workspace' };
  const confirmedRequester = { id: 'verified-requester', name: 'Verified requester in the workspace' };
  const latestRequester = { id: 'latest-requester', name: 'Requester corrected by another employee' };
  const empty = { id: null, name: null };
  const requests: Array<{ role: string; expectedVersion: number }> = [];
  const previousFetch = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/impact')) return jsonResponse({
      participantsVersion: 12 + requests.length, routingSnapshotUnchanged: true, portalRequesterEffect: 'hide_live_rfq',
      quotations: { status: 'permission_required' }, salesOrders: { status: 'permission_required' },
    });
    if (path.startsWith('/api/proxy/companies?')) {
      const company = requests.length ? confirmedRequester : confirmedBuyer;
      return jsonResponse({ total: 1, items: [{ id: company.id, displayName: 'Name shown in CRM search', taxId: 'TAX-FIX', isActive: true }] });
    }
    if (init?.method !== 'PATCH') throw new Error(`Unexpected request ${path}`);
    requests.push(JSON.parse(String(init.body)));
    const requester = requests.length === 1 ? original : confirmedRequester;
    return jsonResponse({ rfq: { id: 'fixture-rfq', participantsVersion: 12 + requests.length,
      requesterCompanyId: requester.id, requesterCompanyName: requester.name,
      endCustomerCompanyId: confirmedBuyer.id, endCustomerCompanyName: confirmedBuyer.name } });
  }) as typeof fetch;
  const form = (version: number, requester = original, rfqId = 'fixture-rfq', actorScope = 'fixture-staff', canRead = true) =>
    <RfqParticipantCorrection key={`${actorScope}:${rfqId}`} rfqId={rfqId} actorScope={actorScope}
      requester={requester} endCustomer={empty} version={version} canEdit={canRead} canReadCompanies={canRead} />;
  const correct = async (action: string) => {
    await staff.click(await screen.findByRole('button', { name: action }));
    await staff.type(await screen.findByLabelText('Exact tax ID'), 'TAX-FIX');
    await staff.click(screen.getByRole('button', { name: 'Find CRM cards' }));
    await staff.click(await screen.findByRole('radio', { name: /Name shown in CRM search/ }));
    await staff.type(screen.getByLabelText('Correction reason'), 'Verified the company from the source.');
    await staff.click(screen.getByRole('button', { name: 'Save correction' }));
  };
  try {
    const view = render(form(12));
    await correct('Change end customer');
    expect(await screen.findByRole('link', { name: confirmedBuyer.name })).toBeTruthy();
    await correct('Change requester');
    expect(await screen.findByRole('link', { name: confirmedRequester.name })).toBeTruthy();
    expect(screen.getByRole('link', { name: confirmedBuyer.name })).toBeTruthy();
    expect(requests).toEqual([
      expect.objectContaining({ role: 'endCustomer', expectedVersion: 12 }),
      expect.objectContaining({ role: 'requester', expectedVersion: 13 }),
    ]);
    view.rerender(form(13));
    expect(screen.getByRole('link', { name: confirmedRequester.name })).toBeTruthy();
    view.rerender(form(15, latestRequester));
    expect(screen.getByRole('link', { name: latestRequester.name })).toBeTruthy();
    view.rerender(form(13));
    expect(screen.getByRole('link', { name: latestRequester.name })).toBeTruthy();

    view.rerender(form(13, original, 'fixture-rfq', 'fixture-staff', false));
    expect(screen.queryByText(latestRequester.name)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    view.rerender(form(1, original, 'different-rfq'));
    expect(screen.queryByText(latestRequester.name)).toBeNull();
    view.rerender(form(1, original, 'different-rfq', 'different-employee'));
    expect(screen.queryByText(confirmedBuyer.name)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  } finally {
    global.fetch = previousFetch;
    sessionStorage.clear();
  }
});
