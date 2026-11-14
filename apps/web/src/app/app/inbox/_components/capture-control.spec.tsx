/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { webcrypto } from 'node:crypto';
import { dict } from '@/lib/i18n';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { CaptureControl } from './capture-control';

jest.mock('@/components/providers', () => ({
  useLocale: () => {
    const { dict: locales } = jest.requireActual('@/lib/i18n');
    return { locale: 'en', t: locales.en };
  },
}));

installBrowserShims();
// The request fingerprint is a SHA-256 digest; jsdom has no SubtleCrypto.
Object.defineProperty(globalThis.crypto, 'subtle', { value: webcrypto.subtle, configurable: true });

const copy = dict.en.pages.inbox as unknown as Record<string, string>;
const user = userEvent.setup({ delay: null });

const capture = {
  id: 'capture-1', sourceType: 'phone', sourceChannel: 'manual', externalRef: 'call-1',
  observedAt: '2026-07-11T08:00:01.000Z', classificationStatus: 'needs_clarification', intentCode: 'rfq',
  ambiguity: { missing_field: 'spindle taper <script>alert(1)</script>' }, disposition: 'clarification_visible',
  dispositionReason: null, primaryEntityType: 'rfq', primaryEntityId: 'rfq-1', primaryEntityLabel: 'RFQ-1', controlledTaskId: 'task-1',
};
const metric = (availability: string, value: number | null) => ({
  code: 'control_completeness', availability, value, unit: 'ratio', numerator: value === null ? null : 0,
  denominator: value === null ? null : 1, sampleSize: value === null ? null : 1, unavailableReason: null,
  numeratorCaptureIds: value === null ? [] : ['capture-1'], denominatorCaptureIds: value === null ? [] : ['capture-1'], contributions: [],
});
const startsWith = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
const field = (label: string) => screen.getByLabelText(startsWith(label));

describe('manual capture form', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
  function open(answer: (call: Call, number: number) => Response) {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/tasks/assignees')) return jsonResponse({ items: [{ id: 'user-sales', displayName: 'Sales' }] });
      if (init?.method !== 'POST') return jsonResponse({ items: [capture], total: 1, limit: 25, offset: 0 });
      const call = { url, headers: (init.headers ?? {}) as Record<string, string>, body: JSON.parse(String(init.body)) };
      calls.push(call);
      return answer(call, calls.length);
    }) as never;
    render(<CaptureControl mode="manual" />);
    return calls;
  }
  async function fillAndSubmit(overrides: Partial<Record<'note' | 'next', string>> = {}) {
    await user.type(field(copy.submissionId!), 'call-1');
    await user.type(field(copy.sourceNote!), overrides.note ?? 'Customer asked for a spindle quotation');
    await user.selectOptions(field(copy.owner!), await screen.findByRole('option', { name: 'Sales' }));
    await user.selectOptions(field(copy.role!), 'sales_manager');
    await user.type(field(copy.nextAction!), overrides.next ?? 'Confirm spindle taper');
    await user.click(screen.getByRole('button', { name: copy.createControlledWork }));
  }
  const reserved = (duplicate: boolean, controlled: boolean) =>
    jsonResponse({ capture: { ...capture, controlledTaskId: controlled ? 'task-1' : null }, reserved: !duplicate, duplicate });

  it('keyed by the submission id: a resubmitted id reuses the capture and opens no second task', async () => {
    const calls = open(({ url }, n) => {
      if (url.endsWith('/captures/reserve')) return n === 1 ? reserved(false, false) : reserved(true, true);
      return jsonResponse(capture);
    });
    await fillAndSubmit();
    expect(await screen.findByText(copy.captureCreated!)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: copy.createControlledWork }));
    expect(await screen.findByText(copy.captureDuplicate!)).toBeTruthy();

    const reserves = calls.filter((call) => call.url.endsWith('/captures/reserve'));
    expect(reserves).toHaveLength(2);
    expect(reserves.map((call) => call.headers['Idempotency-Key'])).toEqual(['call-1', 'call-1']);
    expect(reserves[0]!.body).toMatchObject({ sourceType: 'phone', sourceChannel: 'manual', deduplicationKey: 'call-1' });
    expect(calls.filter((call) => call.url.endsWith('/control'))).toHaveLength(1);
  });

  it('does not report success when placing the capture under control fails', async () => {
    open(({ url }) => (url.endsWith('/captures/reserve') ? reserved(false, false) : jsonResponse({ message: 'nope' }, 500)));
    await fillAndSubmit();

    expect(await screen.findByText(startsWith(copy.captureFailed!))).toBeTruthy();
    expect(screen.queryByText(copy.captureCreated!)).toBeNull();
  });

  it('refuses a capture whose required text is blank and sends nothing', async () => {
    const calls = open(() => reserved(false, false));
    await fillAndSubmit({ note: '   ' });

    expect(await screen.findByText(copy.captureRequired!)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe('intake control and baseline', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  async function open(metrics: Response) {
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/captures/metrics')) return metrics;
      if (url.endsWith('/captures/capture-1')) return jsonResponse({ ...capture, events: [], operationalLinks: [] });
      return jsonResponse({ items: [capture], total: 1, limit: 25, offset: 0 });
    }) as never;
    render(<CaptureControl mode="control" />);
    await screen.findByText('call-1');
  }
  const openBaseline = () => user.click(screen.getByRole('tab', { name: copy.baseline }));

  it('prints captured ambiguity as text, never as markup', async () => {
    await open(jsonResponse({ window: {}, availability: 'unavailable', metrics: [] }));

    expect(screen.getByText(/spindle taper <script>alert\(1\)<\/script>/)).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();
  });

  it('shows an unavailable metric as unavailable and a real zero as 0%', async () => {
    await open(jsonResponse({ window: {}, availability: 'unavailable', metrics: [metric('unavailable', null)] }));
    await openBaseline();
    expect(screen.getAllByText(copy.metricsUnavailable!).length).toBeGreaterThan(0);
    expect(screen.queryByText('0%')).toBeNull();
  });

  it('shows a real zero ratio as 0%', async () => {
    await open(jsonResponse({ window: {}, availability: 'partial', metrics: [metric('partial', 0)] }));
    await openBaseline();
    expect(await screen.findByText('0%')).toBeTruthy();
  });

  it('opens the capture behind a metric as evidence', async () => {
    await open(jsonResponse({ window: {}, availability: 'partial', metrics: [metric('partial', 0)] }));
    await openBaseline();
    await user.click(await screen.findByRole('button', { name: startsWith(copy.openEvidence!) }));

    const detail = await screen.findByLabelText(copy.evidenceDetail!);
    expect(detail.textContent).toContain('capture-1');
  });

  it('keeps worker intake visible while the company baseline is denied', async () => {
    await open(jsonResponse({ message: 'Forbidden' }, 403));
    expect(screen.getByText('call-1')).toBeTruthy();

    await openBaseline();
    await waitFor(() => expect(screen.getByText(copy.metricsDenied!)).toBeTruthy());
    expect(copy.metricsDenied).toContain('tasks.oversee');
    expect(screen.queryByText('0%')).toBeNull();
  });
});
