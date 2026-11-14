import { renderToStaticMarkup } from 'react-dom/server';
import type { ControlledWorkItem } from '@/lib/domain';
import { AttentionSection, KpiCard } from './dashboard-presentation';

jest.mock('next/navigation', () => ({ redirect: jest.fn() }));

describe('Dashboard work counter scope', () => {
  it('shows the full personal queue total instead of the fetched page size', () => {
    const item = {
      id: 'task-1',
      title: 'Follow up',
      status: 'open',
      priority: 'normal',
      isOverdue: false,
      isException: false,
      dueDate: null,
      nextAction: null,
      salesOrderNo: null,
      rfqNo: null,
      quotationNo: null,
      purchaseOrderNo: null,
      shipmentNo: null,
      claimNo: null,
      companyName: null,
    } as ControlledWorkItem;

    const html = renderToStaticMarkup(
      <AttentionSection
        title="My work"
        items={Array.from({ length: 25 }, (_, index) => ({
          ...item,
          id: `task-${index}`,
        }))}
        total={172}
        moreLabel="{count} more in the full queue"
      />,
    );

    expect(html).toContain('>172<');
    expect(html).toContain('168 more in the full queue');
    expect(html).not.toContain('>25<');
  });

  it('renders the Inbox scope explanation as visible, described supporting text', () => {
    const html = renderToStaticMarkup(
      <KpiCard
        label="Untriaged Inbox"
        value={9}
        tone="attention"
        href="/app/inbox"
        sub="2 unread · 1 action required"
        hint="The main number is visible Inbox threads not yet triaged."
      />,
    );

    expect(html).toContain('The main number is visible Inbox threads not yet triaged.');
    expect(html).toContain('aria-describedby="dashboard-kpi-hint-app-inbox"');
    expect(html).toContain('id="dashboard-kpi-hint-app-inbox"');
    expect(html).not.toContain('title="The main number is visible Inbox threads not yet triaged."');
  });
});
