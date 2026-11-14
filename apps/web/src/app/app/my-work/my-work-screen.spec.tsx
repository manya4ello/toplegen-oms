/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import MyWorkPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));
jest.mock('../my-tasks/task-create-modal', () => ({ TaskCreateModal: () => null, default: () => null }));

const copy = dict.en.pages.myWork;
const task = {
  kind: 'task', id: '33333333-3333-4333-8333-333333333333', taskNo: 'TASK-042', title: 'Clarify spindle specification', status: 'waiting',
  priority: 'high', dueDate: '2026-07-10T00:00:00.000Z', notes: null, assigneeId: '22222222-2222-4222-8222-222222222222', assigneeName: 'Sales Manager',
  creatorId: '11111111-1111-4111-8111-111111111111', creatorName: 'Director', completedAt: null, createdAt: '2026-07-09T08:00:00.000Z',
  updatedAt: '2026-07-10T08:00:00.000Z', controlVersion: 1, processKey: 'sales', responsibleRoleCode: 'sales_manager', executorType: 'human',
  executorId: '22222222-2222-4222-8222-222222222222', executorName: 'Sales Manager', nextAction: 'Call the customer and confirm the spindle taper',
  waitingPartyType: 'customer', waitingPartyId: null, waitingPartyName: 'Atlas Industrial', waitingReason: 'Technical clarification required',
  sourceType: 'phone', sourceId: null, sourceLabel: 'Incoming call', exceptionReason: 'Required specification is missing', staleAt: '2026-07-10T12:00:00.000Z',
  activatedAt: '2026-07-09T08:00:00.000Z', companyId: '44444444-4444-4444-8444-444444444444', companyName: 'Atlas Industrial', rfqId: null, rfqNo: null,
  quotationId: null, quotationNo: null, salesOrderId: null, salesOrderNo: null, purchaseOrderId: null, purchaseOrderNo: null, shipmentId: null,
  shipmentNo: null, claimId: null, claimNo: null, isOverdue: true, isStale: true, isControlled: true, isException: true, openAlertCount: 1,
  captureId: 'capture-0001', captureSourceType: 'phone', captureExternalRef: 'call-2026-07-11-001', captureDisposition: 'controlled_new',
};
const response = { items: [task], total: 1, limit: 25, offset: 0, summary: { total: 1, open: 0, waiting: 1, overdue: 1, stale: 1, exceptions: 1, uncontrolled: 0 } };

describe('My Work screen', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(workItems: (query: URLSearchParams) => Response = () => jsonResponse(response)) {
    const queries: URLSearchParams[] = [];
    global.fetch = jest.fn().mockImplementation(async (url: string) => {
      if (url.startsWith('/api/proxy/work-items')) {
        const query = new URL(url, 'http://localhost').searchParams;
        queries.push(query);
        return workItems(query);
      }
      if (url.startsWith('/api/proxy/tasks/assignees')) return jsonResponse({ items: [{ id: task.assigneeId, displayName: task.assigneeName }] });
      if (url.startsWith('/api/proxy/companies')) return jsonResponse({ items: [{ id: task.companyId, displayName: 'Atlas Industrial', legalName: 'Atlas Industrial' }] });
      throw new Error(`unexpected request ${url}`);
    }) as never;
    render(<MyWorkPage />);
    await screen.findByText('Clarify spindle specification');
    return queries;
  }

  it('shows each controlled task once with its owner, next action, waiting party, source trace and exception', async () => {
    await open();
    const rows = screen.getAllByRole('row').filter((row) => row.textContent?.includes('TASK-042'));
    expect(rows).toHaveLength(1);
    const row = within(rows[0] as HTMLElement);

    expect(row.getByText('Clarify spindle specification')).toBeTruthy();
    expect(row.getByText('Call the customer and confirm the spindle taper')).toBeTruthy();
    expect(row.getByText('Sales Manager', { selector: 'p' })).toBeTruthy(); // owner, not only the executor line
    expect(row.getByText('Atlas Industrial', { selector: 'p' })).toBeTruthy(); // the party we are waiting for, not only the company label
    expect(row.getByText('Technical clarification required')).toBeTruthy();
    expect(row.getByText('Required specification is missing')).toBeTruthy();
    const source = row.getByRole('link', { name: `${copy.openCapture}: capture-0001` });
    expect(source.getAttribute('href')).toBe('/app/inbox?capture=capture-0001');
  });

  it('asks the server for the chosen state, and for all work when switched from personal scope', async () => {
    const queries = await open();
    expect(queries.at(-1)?.get('scope')).toBe('mine');
    expect(queries.at(-1)?.has('status')).toBe(false);

    await userEvent.selectOptions(screen.getByLabelText(copy.colState), 'waiting');
    await waitFor(() => expect(queries.at(-1)?.get('status')).toBe('waiting'));

    await userEvent.click(screen.getByRole('button', { name: copy.scopeAll }));
    await waitFor(() => expect(queries.at(-1)?.get('scope')).toBe('all'));
    expect(queries.at(-1)?.get('status')).toBe('waiting');
  });

  it('shows an explicit denied state for all work and offers a safe return to personal scope', async () => {
    const queries = await open((query) => (query.get('scope') === 'all' ? jsonResponse({ message: 'Forbidden' }, 403) : jsonResponse(response)));
    await userEvent.click(screen.getByRole('button', { name: copy.scopeAll }));

    expect(await screen.findByRole('heading', { name: copy.deniedTitle })).toBeTruthy();
    expect(screen.queryByText('Clarify spindle specification')).toBeNull();

    await userEvent.click(screen.getAllByRole('button', { name: copy.scopeMine }).at(-1) as HTMLElement);
    expect(await screen.findByText('Clarify spindle specification')).toBeTruthy();
    expect(queries.at(-1)?.get('scope')).toBe('mine');
    expect(screen.queryByRole('heading', { name: copy.deniedTitle })).toBeNull();
  });
});
