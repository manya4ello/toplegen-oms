import { RfqsService } from './rfqs.service';

const actor = {
  id: 'user-1',
  login: 'sales@example.com',
  displayName: 'Sales User',
  tenantId: 'tenant-1',
  roles: ['sales'],
} as never;

function createHarness() {
  const thread = {
    thread: {
      id: 'dd000001-0000-0000-0000-000000000099',
      subject: 'Quote widgets',
      sourceType: 'email',
      assignedUser: null,
      receivedAt: new Date().toISOString(),
      companyName: 'Acme',
      contactName: null,
    },
    requesterCompanyId: 'company-1',
    linkedRfqId: null,
    messages: [{ bodyText: '10 widgets' }],
  };
  const inbox = {
    requireThreadCapabilities: jest.fn().mockResolvedValue(undefined),
    getThreadRecordInternal: jest.fn().mockResolvedValue(thread),
    convertToRfq: jest.fn().mockResolvedValue(undefined),
  };
  const service = new RfqsService(
    inbox as never,
    { connectionEnabled: false } as never,
    { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    {} as never,
  );
  (
    service as unknown as { rfqsByTenant: Map<string, Promise<unknown[]>> }
  ).rfqsByTenant.set('tenant-1', Promise.resolve([]));
  const createFromThread = (
    service as unknown as {
      createFromThread: (
        threadId: string,
        actor: typeof actor,
      ) => ReturnType<RfqsService['getRfqWorkspace']>;
    }
  ).createFromThread.bind(service);
  return { service, inbox, createFromThread };
}

describe('RfqsService createFromThread retry safety', () => {
  it('coalesces concurrent conversions into one RFQ creation', async () => {
    const { inbox, createFromThread } = createHarness();

    const [first, concurrent] = await Promise.all([
      createFromThread('dd000001-0000-0000-0000-000000000099', actor),
      createFromThread('dd000001-0000-0000-0000-000000000099', actor),
    ]);

    expect(concurrent.rfq.id).toBe(first.rfq.id);
    expect(first.lines[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(inbox.convertToRfq).toHaveBeenCalledTimes(1);
  });

  it('returns the existing source RFQ on retry instead of creating a duplicate', async () => {
    const { service, inbox, createFromThread } = createHarness();

    const first = await createFromThread(
      'dd000001-0000-0000-0000-000000000099',
      actor,
    );
    const retry = await createFromThread(
      'dd000001-0000-0000-0000-000000000099',
      actor,
    );

    expect(retry.rfq.id).toBe(first.rfq.id);
    expect(inbox.convertToRfq).toHaveBeenCalledTimes(2);
    const records = await (
      service as unknown as { rfqsByTenant: Map<string, Promise<unknown[]>> }
    ).rfqsByTenant.get('tenant-1');
    expect(records).toHaveLength(1);
  });
});
