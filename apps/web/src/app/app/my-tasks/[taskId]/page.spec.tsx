/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { dict } from '@/lib/i18n';
import { jsonResponse as json } from '@/test-support/dom-shims.test';
import TaskDetailPage from './page';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));
jest.mock('next/navigation', () => ({ useParams: () => ({ taskId: '33333333-3333-4333-8333-333333333333' }) }));

const copy = dict.en.pages.myWork;
const task = {
  kind: 'task', id: '33333333-3333-4333-8333-333333333333', taskNo: 'TASK-042', title: 'Clarify spindle specification', status: 'waiting',
  priority: 'high', dueDate: '2026-07-10T00:00:00.000Z', notes: 'Customer did not specify the taper.', assigneeId: '22222222-2222-4222-8222-222222222222',
  assigneeName: 'Sales Manager', creatorId: '11111111-1111-4111-8111-111111111111', creatorName: 'Director', completedAt: null,
  createdAt: '2026-07-09T08:00:00.000Z', updatedAt: '2026-07-10T08:00:00.000Z', controlVersion: 1, processKey: 'sales', responsibleRoleCode: 'sales_manager',
  executorType: 'human', executorId: '22222222-2222-4222-8222-222222222222', executorName: 'Sales Manager',
  nextAction: 'Call the customer and confirm the spindle taper', waitingPartyType: 'customer', waitingPartyId: null, waitingPartyName: 'Atlas Industrial',
  waitingReason: 'Technical clarification required', sourceType: 'phone', sourceId: null, sourceLabel: 'Incoming call',
  exceptionReason: 'Required specification is missing', staleAt: '2026-07-10T12:00:00.000Z', activatedAt: '2026-07-09T08:00:00.000Z', companyId: null,
  companyName: null, rfqId: null, rfqNo: null, quotationId: null, quotationNo: null, salesOrderId: null, salesOrderNo: null, purchaseOrderId: null,
  purchaseOrderNo: null, shipmentId: null, shipmentNo: null, claimId: null, claimNo: null, isOverdue: true, isStale: true, isControlled: true,
  isException: true, openAlertCount: 1,
  history: [{ id: 'event-1', eventType: 'created', actorType: 'human', actorId: 'u1', actorName: 'Director', actorRoleCode: 'director', detail: {}, createdAt: '2026-07-09T08:00:00.000Z' }],
  handoffs: [{
    id: 'handoff-1', fromUserName: 'Director', fromRoleCode: 'director', toUserName: 'Sales Manager', toRoleCode: 'sales_manager', status: 'accepted',
    reason: 'Initial task assignment', dueAt: '2026-07-10T00:00:00.000Z', acceptedAt: '2026-07-10T08:00:00.000Z', acceptedByUserName: 'Sales Manager',
    escalatedAt: null, escalationReason: null, createdAt: '2026-07-09T08:00:00.000Z',
  }],
  alerts: [{ id: 'alert-1', severity: 'attention', status: 'open', category: 'missing_spec', title: 'Missing spindle taper', detail: 'Required specification is missing', dueAt: '2026-07-10T00:00:00.000Z', createdAt: '2026-07-09T08:00:00.000Z' }],
};

describe('controlled task detail', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function open(detail: () => Response) {
    global.fetch = jest.fn().mockImplementation(async (url: string) => {
      if (url === `/api/proxy/tasks/${task.id}`) return detail();
      if (url.startsWith('/api/proxy/tasks/assignees')) return json({ items: [] });
      throw new Error(`unexpected request ${url}`);
    }) as never;
    render(<TaskDetailPage />);
  }
  const section = (heading: string) => (screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement).textContent ?? '';

  it('exposes the audit history, the ownership handoffs and the alerts of the same controlled task', async () => {
    open(() => json(task));

    expect(await screen.findByText('Call the customer and confirm the spindle taper')).toBeTruthy();
    expect(section(copy.history)).toContain('created');
    expect(section(copy.history)).toContain('Director · director');
    expect(section(copy.handoffs)).toContain('Director → Sales Manager');
    expect(section(copy.handoffs)).toContain('Initial task assignment');
    expect(section(copy.alerts)).toContain('Missing spindle taper');
  });

  it('says the task was not found instead of showing an empty record', async () => {
    open(() => json({}, 404));

    expect(await screen.findByText(copy.notFound)).toBeTruthy();
    expect(screen.queryByText('Clarify spindle specification')).toBeNull();
  });
});
