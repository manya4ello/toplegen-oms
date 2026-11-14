import { ServiceUnavailableException } from '@nestjs/common';
import { InboxDraftService } from './inbox-draft.service';

const actor = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-1',
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['sales'],
  permissions: ['communication.draft'],
};

function createHarness(options?: {
  aiFailure?: Error;
  persistenceFailure?: Error;
  rfqLookupFailure?: Error;
  linkedRfqId?: string | null;
  messages?: Array<{ direction: string; bodyText: string }>;
  rfq?: Record<string, unknown> | null;
  databaseConnected?: boolean;
}) {
  const completion = options?.aiFailure
    ? jest.fn().mockRejectedValue(options.aiFailure)
    : jest.fn().mockResolvedValue({
        choices: [{ message: { content: 'Prepared response' } }],
      });
  const createDraft = options?.persistenceFailure
    ? jest.fn().mockRejectedValue(options.persistenceFailure)
    : jest.fn().mockResolvedValue({
        id: 'draft-1',
        revision: 1,
        state: 'draft',
        autonomyMode: 'approval_required',
      });
  const findRfq = options?.rfqLookupFailure
    ? jest.fn().mockRejectedValue(options.rfqLookupFailure)
    : jest.fn().mockResolvedValue(options?.rfq ?? null);
  const service = new InboxDraftService(
    {
      requireThreadCapabilities: jest.fn().mockResolvedValue(undefined),
      getThreadWorkspace: jest.fn().mockResolvedValue({
        thread: {
          subject: 'RFQ 42',
          riskLevel: 'medium',
          linkedEntityType: options?.linkedRfqId ? 'rfq' : null,
          linkedEntityId: options?.linkedRfqId ?? null,
          linkedEntityRef: options?.linkedRfqId ? 'RFQ-42' : null,
        },
        linkedRfqId: options?.linkedRfqId ?? null,
        messages: options?.messages ?? [
          { direction: 'incoming', bodyText: 'Please quote part 42' },
        ],
      }),
    } as never,
    {
      getClientBundle: jest.fn().mockResolvedValue({
        config: { model: 'test-model' },
        client: {
          chat: { completions: { create: completion } },
        },
      }),
    } as never,
    { createDraft } as never,
    {
      connectionEnabled: options?.databaseConnected ?? true,
      salesRfq: { findFirst: findRfq },
    } as never,
  );
  return { service, createDraft, completion, findRfq };
}

describe('InboxDraftService durable AI drafts', () => {
  it('adds only tenant-scoped, linked RFQ facts to the reply context', async () => {
    const { service, createDraft, completion, findRfq } = createHarness({
      linkedRfqId: 'rfq-42',
      messages: [
        { direction: 'incoming', bodyText: 'Please quote part 42' },
        { direction: 'note', bodyText: 'internal operator note' },
      ],
      rfq: {
        rfqNo: 'RFQ-42',
        status: 'new',
        requesterCompanyName: 'Acme Industrial',
        requesterContactName: 'Casey Buyer',
        targetResponseAt: new Date('2026-10-01T00:00:00.000Z'),
        lines: [
          {
            lineNo: 1,
            requestedText: 'Replacement bearing',
            productName: null,
            quantity: { toString: () => '3' },
            uomCode: 'pcs',
            requestedDueDate: new Date('2026-10-15T00:00:00.000Z'),
          },
        ],
      },
    });
    const rfqReader = {
      ...actor,
      permissions: [...actor.permissions, 'rfq.read'],
    };

    const result = await service.generateDraft(
      'thread-1',
      'en',
      rfqReader as never,
      'email',
    );

    expect(findRfq).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rfq-42', tenantId: 'tenant-1' },
      }),
    );
    const userPrompt = completion.mock.calls[0]?.[0].messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content;
    expect(userPrompt).toContain('RFQ-42');
    expect(userPrompt).toContain('Acme Industrial');
    expect(userPrompt).toContain('Casey Buyer');
    expect(userPrompt).toContain('Replacement bearing');
    expect(userPrompt).toContain('"quantity": "3"');
    expect(userPrompt).toContain('"unit": "pcs"');
    expect(userPrompt).not.toContain('internal operator note');
    expect(createDraft).toHaveBeenCalledWith(
      'thread-1',
      expect.objectContaining({
        bodyText: 'Prepared response',
        source: 'ai_assistant',
      }),
      rfqReader,
    );
    expect(result.draftId).toBe('draft-1');
  });

  it('bounds long RFQ and conversation context and tells the operator it was shortened', async () => {
    const { service, completion, findRfq } = createHarness({
      linkedRfqId: 'rfq-42',
      messages: [{ direction: 'incoming', bodyText: 'M'.repeat(100000) }],
      rfq: {
        rfqNo: 'RFQ-42',
        status: 'new',
        requesterCompanyName: 'Acme Industrial',
        requesterContactName: null,
        targetResponseAt: null,
        lines: Array.from({ length: 13 }, (_, index) => ({
          lineNo: index + 1,
          requestedText: `part-${index + 1} ${'L'.repeat(2000)}`,
          quantity: { toString: () => '1' },
          uomCode: 'pcs',
          requestedDueDate: null,
        })),
      },
    });
    const rfqReader = {
      ...actor,
      permissions: [...actor.permissions, 'rfq.read'],
    };

    const result = await service.generateDraft(
      'thread-1',
      'en',
      rfqReader as never,
      'email',
    );

    expect(findRfq).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          lines: expect.objectContaining({ take: 13 }),
        }),
      }),
    );
    const userPrompt = completion.mock.calls[0]?.[0].messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content as string;
    expect(userPrompt.length).toBeLessThan(16000);
    expect(userPrompt).toContain('"additionalLinesOmitted": true');
    expect(userPrompt).toContain('part-12');
    expect(userPrompt).not.toContain('part-13');
    expect(userPrompt).toContain('[truncated]');
    expect(result.contextTruncated).toBe(true);
  });

  it('scopes linked RFQ lookup to the actor tenant even for a stale cross-tenant link', async () => {
    const { service, findRfq, completion } = createHarness({
      linkedRfqId: 'rfq-42',
      rfq: null,
    });
    const otherTenantActor = {
      ...actor,
      tenantId: 'tenant-other',
      permissions: [...actor.permissions, 'rfq.read'],
    };

    await service.generateDraft(
      'thread-1',
      'en',
      otherTenantActor as never,
      'email',
    );

    expect(findRfq).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rfq-42', tenantId: 'tenant-other' },
      }),
    );
    const userPrompt = completion.mock.calls[0]?.[0].messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content;
    expect(userPrompt).not.toContain('RFQ-42');
  });

  it('does not query RFQ context when the operator lacks rfq.read', async () => {
    const { service, completion, findRfq } = createHarness({
      linkedRfqId: 'rfq-42',
      rfq: {
        rfqNo: 'RFQ-42',
        status: 'new',
        requesterCompanyName: 'Acme Industrial',
        requesterContactName: null,
        targetResponseAt: null,
        lines: [],
      },
    });

    await service.generateDraft('thread-1', 'en', actor as never, 'email');

    expect(findRfq).not.toHaveBeenCalled();
    const userPrompt = completion.mock.calls[0]?.[0].messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content;
    expect(userPrompt).not.toContain('Acme Industrial');
  });

  it('does not attempt RFQ lookup for an unlinked thread', async () => {
    const { service, findRfq, completion } = createHarness();
    const rfqReader = {
      ...actor,
      permissions: [...actor.permissions, 'rfq.read'],
    };

    await service.generateDraft('thread-1', 'en', rfqReader as never, 'email');

    expect(findRfq).not.toHaveBeenCalled();
    expect(completion).toHaveBeenCalledTimes(1);
  });

  it('skips all draft/context work when there is no inbound message', async () => {
    const { service, createDraft, completion, findRfq } = createHarness({
      linkedRfqId: 'rfq-42',
      messages: [
        { direction: 'note', bodyText: 'internal operator note' },
        { direction: 'outgoing', bodyText: 'Previous reply' },
      ],
    });
    const rfqReader = {
      ...actor,
      permissions: [...actor.permissions, 'rfq.read'],
    };

    await expect(
      service.generateDraft('thread-1', 'en', rfqReader as never, 'email'),
    ).resolves.toEqual({ draft: '' });

    expect(findRfq).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('fails closed if linked RFQ context cannot be loaded', async () => {
    const { service, createDraft, completion } = createHarness({
      linkedRfqId: 'rfq-42',
      rfqLookupFailure: new Error('database unavailable'),
    });
    const rfqReader = {
      ...actor,
      permissions: [...actor.permissions, 'rfq.read'],
    };

    const promise = service.generateDraft(
      'thread-1',
      'en',
      rfqReader as never,
      'email',
    );

    await expect(promise).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(promise).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'AI_DRAFT_CONTEXT_UNAVAILABLE',
      }),
    });
    expect(completion).not.toHaveBeenCalled();
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('surfaces a distinct failure when generated text cannot be persisted', async () => {
    const { service } = createHarness({
      persistenceFailure: new Error('database unavailable'),
    });

    const promise = service.generateDraft(
      'thread-1',
      'en',
      actor as never,
      'email',
    );

    await expect(promise).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(promise).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'AI_DRAFT_PERSISTENCE_FAILED',
      }),
    });
  });

  it('surfaces provider failure instead of returning an ambiguous empty draft', async () => {
    const { service, createDraft } = createHarness({
      aiFailure: new Error('provider unavailable'),
    });

    const promise = service.generateDraft(
      'thread-1',
      'en',
      actor as never,
      'email',
    );

    await expect(promise).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(promise).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_DRAFT_GENERATION_FAILED' }),
    });
    expect(createDraft).not.toHaveBeenCalled();
  });
});
