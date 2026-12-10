import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { RfqsService } from './rfqs.service';
import type { ReviewedRfqIntakeCommand } from './rfqs.types';

const actor = {
  id: '10000000-0000-0000-0000-000000000001',
  login: 'sales@example.com',
  displayName: 'Sales User',
  tenantId: 'tenant-1',
  roles: ['sales_manager'],
  permissions: ['rfq.write', 'inbox.read', 'inbox.write'],
} as never;

const command: ReviewedRfqIntakeCommand = {
  requesterCompanyId: '20000000-0000-0000-0000-000000000001',
  requesterContactId: '30000000-0000-0000-0000-000000000001',
  responsibleUserId: '10000000-0000-0000-0000-000000000001',
  responsibleRoleCode: 'sales_manager',
  nextAction: 'Review the request and start sourcing',
  targetResponseAt: '2026-07-12T12:00:00.000Z',
  sourceNotes: 'Customer called the sales desk.',
  lines: [
    {
      requestedText: '10 verified widgets',
      productId: '40000000-0000-0000-0000-000000000001',
      quantity: 10,
      uom: 'pcs',
    },
  ],
};

function harness(
  overrides: Record<string, unknown> = {},
  options: { withoutCapture?: boolean } = {},
) {
  const prisma = {
    connectionEnabled: true,
    crmCompany: {
      findFirst: jest.fn().mockResolvedValue({
        id: command.requesterCompanyId,
        displayName: 'Acme',
      }),
    },
    crmContact: {
      findFirst: jest.fn().mockResolvedValue({
        id: command.requesterContactId,
        fullName: 'Jane Buyer',
      }),
    },
    authUser: {
      findFirst: jest.fn().mockResolvedValue({
        id: command.responsibleUserId,
        displayName: 'Sales User',
        rolesJson: ['sales_manager'],
      }),
    },
    catalogProduct: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: command.lines[0].productId,
          defaultName: 'Verified Widget',
        },
      ]),
    },
    captureRecord: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({
        id: '60000000-0000-0000-0000-000000000001',
        controlledTaskId: '70000000-0000-0000-0000-000000000001',
        primaryEntityType: 'inbox_thread',
        primaryEntityId: '50000000-0000-0000-0000-000000000001',
      }),
    },
    salesRfq: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findFirstOrThrow: jest
        .fn()
        .mockResolvedValue({ updatedAt: new Date('2026-10-12T00:00:00.000Z') }),
    },
    salesIntakeThread: {
      findFirst: jest.fn(async () => {
        const saved = await inbox.getThreadRecordInternal();
        return {
          ...saved,
          ...saved.thread,
          createdAt: new Date(saved.thread.receivedAt),
        };
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    task: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ status: 'open', assigneeId: actor.id }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    taskEvent: { create: jest.fn().mockResolvedValue({}) },
    handoff: { findFirst: jest.fn().mockResolvedValue(null) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
    ...overrides,
  };
  prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
  );
  const inbox = {
    requireThreadCapabilities: jest.fn().mockResolvedValue(undefined),
    getThreadRecordInternal: jest.fn().mockResolvedValue({
      thread: {
        id: '50000000-0000-0000-0000-000000000001',
        subject: 'Need discs',
        sourceType: 'email',
        receivedAt: '2026-07-11T10:00:00.000Z',
        linkedEntityType: 'task',
        linkedEntityId: '70000000-0000-0000-0000-000000000001',
        companyName: null,
        contactName: null,
        assignedUser: null,
      },
      requesterCompanyId: command.requesterCompanyId,
      requesterContactId: command.requesterContactId,
      ownerUserId: command.responsibleUserId,
      linkedRfqId: null,
      messages: [{ bodyText: 'Need disc pricing urgently' }],
    }),
    convertToRfq: jest.fn().mockResolvedValue(undefined),
    invalidateCommittedThreadCache: jest.fn(),
  };
  const audit = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
    recordEventDurably: jest.fn().mockResolvedValue({
      id: '60000000-0000-0000-0000-000000000001',
    }),
    rememberEvent: jest.fn(),
  };
  const capture = {
    receive: jest.fn().mockResolvedValue({
      capture: {
        id: '60000000-0000-0000-0000-000000000001',
        disposition: null,
      },
      reserved: true,
      duplicate: false,
      requiresProcessing: true,
    }),
    classify: jest.fn().mockResolvedValue({}),
    markVisibleFailure: jest.fn().mockResolvedValue({}),
    linkOperational: jest.fn().mockResolvedValue({}),
    ensureControlled: jest
      .fn()
      .mockResolvedValue({
        controlledTaskId: '70000000-0000-0000-0000-000000000001',
      }),
  };
  const handoffs = {
    createHandoff: jest.fn().mockResolvedValue({ id: 'handoff-1' }),
  };
  const access = {
    requireThreadCapabilities: jest.fn().mockResolvedValue(undefined),
  };
  const service = new RfqsService(
    inbox as never,
    prisma as never,
    audit as never,
    {} as never,
    { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    handoffs as never,
    (options.withoutCapture ? undefined : capture) as never,
    access as never,
  );
  return { service, prisma, inbox, audit, capture, handoffs, access };
}

const THREAD_ID = '50000000-0000-0000-0000-000000000001';
const CAPTURE_ID = '60000000-0000-0000-0000-000000000001';
const TASK_ID = '70000000-0000-0000-0000-000000000001';
const OTHER_USER_ID = '10000000-0000-0000-0000-000000000002';

function withLines(lines: Array<Record<string, unknown>>) {
  return { ...command, lines: lines as ReviewedRfqIntakeCommand['lines'] };
}

const ambiguousLine = { ...command.lines[0], quantity: 0, uom: '' };

describe('reviewed RFQ intake preview', () => {
  it('is ready with the company, contact, owner and product names of the current tenant', async () => {
    const { service } = harness();

    const result = await service.previewPhoneIntake(command, actor);

    expect(result.status).toBe('ready');
    expect(result.issues).toEqual([]);
    expect(result.draft).toMatchObject({
      requesterCompanyName: 'Acme',
      requesterContactName: 'Jane Buyer',
      responsibleUserName: 'Sales User',
      source: { type: 'phone' },
      lines: [{ productName: 'Verified Widget' }],
    });
  });

  it('keeps a valid Incoterms pair, normalised', async () => {
    const { service } = harness();

    const result = await service.previewPhoneIntake(
      {
        ...command,
        incotermCode: 'fca',
        incotermPlace: ' Haifa Port, Israel ',
      },
      actor,
    );

    expect(result.status).toBe('ready');
    expect(result.draft).toMatchObject({
      incotermCode: 'FCA',
      incotermPlace: 'Haifa Port, Israel',
    });
  });

  it.each([
    [
      'an Incoterms code without a place',
      { incotermCode: 'EXW' },
      'incotermPlace',
      'INCOTERM_PAIR_REQUIRED',
    ],
    [
      'no requester company',
      { requesterCompanyId: '' },
      'requesterCompanyId',
      'REQUIRED',
    ],
    [
      'a requester company id that is not a UUID',
      { requesterCompanyId: 'acme' },
      'requesterCompanyId',
      'INVALID_UUID',
    ],
    [
      'no responsible user',
      { responsibleUserId: '' },
      'responsibleUserId',
      'REQUIRED',
    ],
    [
      'a responsible user id that is not a UUID',
      { responsibleUserId: 'bob' },
      'responsibleUserId',
      'INVALID_UUID',
    ],
    [
      'a role the responsible user does not hold',
      { responsibleRoleCode: 'director' },
      'responsibleRoleCode',
      'ROLE_NOT_ASSIGNED',
    ],
    [
      'no responsible role',
      { responsibleRoleCode: '' },
      'responsibleRoleCode',
      'REQUIRED',
    ],
    ['no next action', { nextAction: '  ' }, 'nextAction', 'REQUIRED'],
    ['no source notes', { sourceNotes: '' }, 'sourceNotes', 'REQUIRED'],
    [
      'an invalid target response date',
      { targetResponseAt: 'soon' },
      'targetResponseAt',
      'INVALID_DATE',
    ],
    [
      'a waiting party without reason or name',
      { waitingPartyType: 'customer' },
      'waitingReason',
      'WAITING_CONTEXT_INCOMPLETE',
    ],
    ['no lines', { lines: [] }, 'lines', 'REQUIRED'],
    [
      'a line without requested text',
      withLines([{ ...command.lines[0], requestedText: ' ' }]),
      'lines[0].requestedText',
      'REQUIRED',
    ],
    [
      'a line with zero quantity',
      withLines([{ ...command.lines[0], quantity: 0 }]),
      'lines[0].quantity',
      'POSITIVE_FINITE_REQUIRED',
    ],
    [
      'a line with a negative quantity',
      withLines([{ ...command.lines[0], quantity: -2 }]),
      'lines[0].quantity',
      'POSITIVE_FINITE_REQUIRED',
    ],
    [
      'a line without a unit',
      withLines([{ ...command.lines[0], uom: '' }]),
      'lines[0].uom',
      'REQUIRED',
    ],
    [
      'an invalid line due date',
      withLines([{ ...command.lines[0], requestedDueDate: 'later' }]),
      'lines[0].requestedDueDate',
      'INVALID_DATE',
    ],
    [
      'a negative target price',
      withLines([{ ...command.lines[0], targetPrice: 'USD -5' }]),
      'lines[0].targetPrice',
      'NON_NEGATIVE_NUMBER_REQUIRED',
    ],
    [
      'a product id that is not a UUID',
      withLines([{ ...command.lines[0], productId: 'widget' }]),
      'lines[0].productId',
      'INVALID_UUID',
    ],
  ])('needs clarification for %s', async (_name, change, field, code) => {
    const { service } = harness();

    const result = await service.previewPhoneIntake(
      { ...command, ...change } as ReviewedRfqIntakeCommand,
      actor,
    );

    expect(result.status).toBe('needs_clarification');
    expect(result.issues).toContainEqual(
      expect.objectContaining({ field, code }),
    );
  });

  it('reports entities of another tenant as missing and creates no RFQ', async () => {
    const { service, prisma } = harness({
      crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
      crmContact: { findFirst: jest.fn().mockResolvedValue(null) },
      catalogProduct: { findMany: jest.fn().mockResolvedValue([]) },
    });

    const result = await service.previewPhoneIntake(command, actor);

    expect(result.status).toBe('needs_clarification');
    expect(result.issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining(['requesterCompanyId', 'lines[0].productId']),
    );
    expect(prisma.salesRfq.create).not.toHaveBeenCalled();
  });

  it('only finds companies the sales manager is responsible for', async () => {
    const companyFind = jest.fn(
      ({ where }: { where: { managerUserId?: string } }) =>
        Promise.resolve(
          where.managerUserId === actor.id
            ? { id: command.requesterCompanyId, displayName: 'Acme' }
            : null,
        ),
    );
    const { service } = harness({ crmCompany: { findFirst: companyFind } });

    await expect(
      service.previewPhoneIntake(command, actor),
    ).resolves.toMatchObject({ status: 'ready' });
  });

  it('does not look up or show a contact when its company is not visible to the user', async () => {
    const contactFind = jest.fn().mockResolvedValue({
      id: command.requesterContactId,
      fullName: 'Sensitive Foreign Contact',
    });
    const { service } = harness({
      crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
      crmContact: { findFirst: contactFind },
    });

    const result = await service.previewPhoneIntake(command, actor);

    expect(result.issues).toEqual([
      expect.objectContaining({ field: 'requesterCompanyId' }),
    ]);
    expect(result.draft.requesterContactName).toBeNull();
    expect(contactFind).not.toHaveBeenCalled();
  });
});

describe('reviewed RFQ intake notes', () => {
  const source = { sourceType: 'offline' as const, sourceChannel: 'internal-api:rfq' };

  it.each(['Operator annotation', ''])('preserves explicit notes %p separately from captured source notes', async (notes) => {
    const { service, prisma, capture } = harness();
    const reviewed = { ...command, notes: `  ${notes}  ` };

    const workspace = await service.confirmReviewedIntake(reviewed, actor, 'reviewed-notes', source);

    expect(workspace.rfq.notes).toBe(notes);
    expect(prisma.salesRfq.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes }),
    }));
    expect(workspace.sourceCapture).toEqual({ id: CAPTURE_ID, sourceType: 'offline' });
    expect(capture.ensureControlled).toHaveBeenCalledWith(CAPTURE_ID,
      expect.objectContaining({ detail: command.sourceNotes }), expect.any(Object), prisma);
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: command.sourceNotes, rfqId: workspace.rfq.id }),
    }));
  });

  it('keeps sourceNotes as RFQ notes for legacy callers omitting notes', async () => {
    const { service, prisma, capture } = harness();

    const workspace = await service.confirmReviewedIntake(command, actor, 'legacy-notes', source);

    expect(workspace.rfq.notes).toBe(command.sourceNotes);
    expect(prisma.salesRfq.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: command.sourceNotes }),
    }));
    expect(capture.ensureControlled).toHaveBeenCalledWith(CAPTURE_ID,
      expect.objectContaining({ detail: command.sourceNotes }), expect.any(Object), prisma);
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: command.sourceNotes }),
    }));
  });

  it('preserves reviewed email notes while keeping source notes on the controlled task', async () => {
    const { service, prisma } = harness();
    const reviewed = { ...command, notes: '  Reviewed email annotation  ' };

    const workspace = await service.confirmThreadIntake(THREAD_ID, reviewed, actor);

    expect(workspace.rfq.notes).toBe('Reviewed email annotation');
    expect(prisma.salesRfq.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: 'Reviewed email annotation' }),
    }));
    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: command.sourceNotes }),
    }));
  });

  it('uses the reviewed structured quantity independently of ambiguous original mail text', async () => {
    const { service, inbox, prisma } = harness();
    const original = await inbox.getThreadRecordInternal();
    inbox.getThreadRecordInternal.mockResolvedValue({
      ...original, messages: [{ ...original.messages[0], bodyText: 'Request 3/4 m tubing or 1,000 pcs' }],
    });
    const reviewed = withLines([{ ...command.lines[0], quantity: 7 }]);
    const workspace = await service.confirmThreadIntake(THREAD_ID, reviewed, actor);

    expect(workspace.lines[0]?.quantity).toBe(7);
    expect(prisma.salesRfq.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        lines: { create: [expect.objectContaining({ quantity: 7 })] },
      }),
    }));
  });

  it.each([null, 42, false, {}, []])('rejects invalid explicit notes %p before capture or creation', async (notes) => {
    const { service, prisma, capture, audit } = harness();

    await expect(service.confirmReviewedIntake(
      { ...command, notes } as ReviewedRfqIntakeCommand, actor, 'invalid-notes', source,
    )).rejects.toMatchObject({
      status: 409, response: {
        code: 'RFQ_INTAKE_NEEDS_CLARIFICATION',
        issues: expect.arrayContaining([expect.objectContaining({ field: 'notes', code: 'INVALID_TYPE' })]),
      },
    });
    expect(capture.receive).not.toHaveBeenCalled();
    expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    expect(prisma.task.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });
});

describe('phone intake', () => {
  it('refuses to confirm an ambiguous quantity and unit and creates no RFQ', async () => {
    const { service, prisma } = harness();

    await expect(
      service.confirmPhoneIntake(
        withLines([ambiguousLine]),
        actor,
        'phone-submission-1',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.salesRfq.create).not.toHaveBeenCalled();
  });

  it('turns an ambiguous submission into visible clarification work instead of an RFQ', async () => {
    const { service, prisma, capture } = harness();

    const result = await service.capturePhoneIntake(
      withLines([ambiguousLine]),
      actor,
      'phone-submission-clarify',
    );

    expect(result).toMatchObject({ status: 'needs_clarification' });
    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'phone',
        deduplicationKey: 'phone-submission-clarify',
      }),
      expect.any(Object),
    );
    expect(capture.classify).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: 'needs_clarification' }),
      expect.any(Object),
    );
    expect(capture.markVisibleFailure).toHaveBeenCalled();
    expect(prisma.salesRfq.create).not.toHaveBeenCalled();
  });

  it('does not classify a clarification again when the same submission was already captured', async () => {
    const { service, capture } = harness();
    capture.receive.mockResolvedValue({
      capture: { id: CAPTURE_ID, disposition: 'needs_clarification' },
      reserved: false,
      duplicate: true,
      requiresProcessing: false,
    });

    await service.capturePhoneIntake(
      withLines([ambiguousLine]),
      actor,
      'again',
    );

    expect(capture.classify).not.toHaveBeenCalled();
    expect(capture.markVisibleFailure).not.toHaveBeenCalled();
  });

  it('cannot hold a clarification without the capture service', async () => {
    const { service } = harness({}, { withoutCapture: true });

    await expect(
      service.capturePhoneIntake(
        withLines([ambiguousLine]),
        actor,
        'no-capture',
      ),
    ).rejects.toMatchObject({ response: { code: 'CAPTURE_UNAVAILABLE' } });
  });

  it('files a clarification under the channel the operator chose', async () => {
    const { service, capture } = harness();

    await service.capturePhoneIntake(
      { ...withLines([ambiguousLine]), sourceChannel: 'email' } as never,
      actor,
      'phone-submission-email',
    );

    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'email',
        sourceChannel: 'email:manual-intake',
      }),
      expect.any(Object),
    );
  });

  it('gives the same fingerprint to two submissions of the same reviewed content', async () => {
    const { service, capture } = harness();
    const reordered = {
      lines: [
        {
          uom: '',
          quantity: 0,
          productId: command.lines[0].productId,
          requestedText: command.lines[0].requestedText,
        },
      ],
      sourceNotes: command.sourceNotes,
      targetResponseAt: command.targetResponseAt,
      nextAction: command.nextAction,
      responsibleRoleCode: command.responsibleRoleCode,
      responsibleUserId: command.responsibleUserId,
      requesterContactId: command.requesterContactId,
      requesterCompanyId: command.requesterCompanyId,
    };

    await service.capturePhoneIntake(
      withLines([ambiguousLine]),
      actor,
      'canonical-1',
    );
    await service.capturePhoneIntake(reordered, actor, 'canonical-2');

    expect(capture.receive.mock.calls[0][0].requestFingerprint).toBe(
      capture.receive.mock.calls[1][0].requestFingerprint,
    );
  });

  it('creates the RFQ straight away when the submission is complete', async () => {
    const { service, capture } = harness();

    const result = await service.capturePhoneIntake(
      command,
      actor,
      'complete-1',
    );

    expect(result).toHaveProperty('rfq');
    expect(capture.markVisibleFailure).not.toHaveBeenCalled();
  });
});

describe('email intake', () => {
  const savedExistingRfq = (overrides: Record<string, unknown> = {}) => ({
    id: '80000000-0000-0000-0000-000000000001',
    rfqNo: 'RFQ-2026-0001',
    status: 'new',
    requesterCompanyId: command.requesterCompanyId,
    requesterContactId: command.requesterContactId,
    requesterCompanyName: 'Acme',
    requesterContactName: 'Jane Buyer',
    responsibleUser: 'Other Owner',
    assignedPurchaser: null,
    receivedAt: new Date('2026-07-11T10:00:00.000Z'),
    targetResponseAt: new Date(command.targetResponseAt!),
    linesCount: 1,
    dealerCompanyName: null,
    endCustomerCompanyName: null,
    sourceThreadId: THREAD_ID,
    notes: command.sourceNotes,
    nextAction: command.nextAction,
    updatedAt: new Date('2026-10-12T00:00:00.000Z'),
    lines: [],
    sourceThread: null,
    linkedQuotationsJson: [],
    timelineJson: [],
    ...overrides,
  });

  describe('preview', () => {
    it('does not invent a product for the request text', async () => {
      const { service } = harness();

      const result = await service.previewThreadIntake(THREAD_ID, actor);

      expect(result.draft.lines[0].productId).toBeUndefined();
      expect(result.draft.lines[0].requestedText).toContain('disc');
    });

    it('needs clarification when the email has no controlled capture task', async () => {
      const { service, prisma } = harness();
      prisma.captureRecord.findFirst.mockResolvedValue(null);

      const result = await service.previewThreadIntake(THREAD_ID, actor);

      expect(result.status).toBe('needs_clarification');
      expect(result.issues).toContainEqual(
        expect.objectContaining({ code: 'SOURCE_NOT_CONTROLLED' }),
      );
    });

    it('is refused for a thread owned by another user', async () => {
      const { service } = harness();

      await expect(
        service.previewThreadIntake(THREAD_ID, {
          ...actor,
          id: OTHER_USER_ID,
        } as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is allowed for an inbox overseer on a thread owned by another user', async () => {
      const { service } = harness();
      const overseer = {
        ...actor,
        id: OTHER_USER_ID,
        permissions: [...actor.permissions, 'tasks.oversee'],
      } as never;

      await expect(
        service.previewThreadIntake(THREAD_ID, overseer),
      ).resolves.toMatchObject({ draft: { source: { type: 'email' } } });
    });
  });

  describe('confirmation', () => {
    it('creates the RFQ, links capture and task, and reports the exact source capture', async () => {
      const { service, prisma, inbox, audit, capture } = harness();

      const workspace = await service.confirmThreadIntake(
        THREAD_ID,
        command,
        actor,
      );

      expect(workspace.sourceCapture).toEqual({
        id: CAPTURE_ID,
        sourceType: 'email',
      });
      expect(prisma.salesRfq.create).toHaveBeenCalledTimes(1);
      expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { linkedRfqId: workspace.rfq.id, status: 'converted' },
        }),
      );
      expect(capture.linkOperational).toHaveBeenCalledWith(
        CAPTURE_ID,
        expect.objectContaining({ entityType: 'rfq', role: 'primary' }),
        expect.any(Object),
        prisma,
      );
      expect(prisma.task.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            rfqId: workspace.rfq.id,
            processKey: 'rfq',
            assigneeId: command.responsibleUserId,
          }),
        }),
      );
      expect(inbox.invalidateCommittedThreadCache).toHaveBeenCalledWith(
        THREAD_ID,
      );
      expect(audit.recordEventDurably).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'rfq.created_from_reviewed_thread',
          entityId: workspace.rfq.id,
        }),
        CAPTURE_ID,
        prisma,
      );
      expect(audit.rememberEvent).toHaveBeenCalled();
    });

    it('is refused for a thread owned by another user', async () => {
      const { service, prisma } = harness();

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, {
          ...actor,
          id: OTHER_USER_ID,
        } as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    });

    it('is refused for a user of another tenant', async () => {
      const { service, prisma } = harness();

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, {
          ...actor,
          tenantId: 'tenant-2',
        } as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    });

    it('reports an unknown thread as not found', async () => {
      const { service, prisma } = harness();
      prisma.salesIntakeThread.findFirst.mockResolvedValue(null);

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is refused when the email has no controlled capture task', async () => {
      const { service, prisma } = harness();
      prisma.captureRecord.findFirst.mockResolvedValue(null);

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    });

    it('is refused when the source capture changes while confirming', async () => {
      const { service, prisma } = harness();
      const capture = (id: string) => ({
        id,
        controlledTaskId: TASK_ID,
        primaryEntityType: 'inbox_thread',
        primaryEntityId: THREAD_ID,
      });
      prisma.captureRecord.findFirst
        .mockResolvedValueOnce(capture(CAPTURE_ID))
        .mockResolvedValueOnce(capture('60000000-0000-0000-0000-000000000099'));

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    });

    it.each(['done', 'canceled'])(
      'is refused when the controlled task is %s',
      async (status) => {
        const { service, prisma } = harness({
          task: {
            findFirst: jest
              .fn()
              .mockResolvedValue({ status, assigneeId: actor.id }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
        });

        await expect(
          service.confirmThreadIntake(THREAD_ID, command, actor),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.salesRfq.create).not.toHaveBeenCalled();
      },
    );

    it('is refused when the controlled task belongs to someone else, unless the user oversees tasks', async () => {
      const taskOfSomeoneElse = () => ({
        task: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ status: 'open', assigneeId: OTHER_USER_ID }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      });
      const refused = harness(taskOfSomeoneElse());
      await expect(
        refused.service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const allowed = harness(taskOfSomeoneElse());
      const overseer = {
        ...actor,
        permissions: [...actor.permissions, 'tasks.oversee'],
      } as never;
      await expect(
        allowed.service.confirmThreadIntake(THREAD_ID, command, overseer),
      ).resolves.toHaveProperty('rfq');
    });

    it('reports failure, with nothing published, when the controlled task cannot be linked', async () => {
      const { service, prisma, inbox, audit } = harness({
        task: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ status: 'open', assigneeId: actor.id }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      });

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(inbox.convertToRfq).not.toHaveBeenCalled();
      expect(audit.recordEventDurably).not.toHaveBeenCalled();
      expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalled();
    });

    it('reports failure when the thread cannot be marked as converted', async () => {
      const { service, prisma, audit } = harness();
      prisma.salesIntakeThread.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(audit.recordEventDurably).not.toHaveBeenCalled();
    });

    it('reports failure, with nothing published, when the durable audit cannot be written', async () => {
      const { service, audit, inbox } = harness();
      audit.recordEventDurably.mockRejectedValueOnce(
        new Error('audit database unavailable'),
      );

      await expect(
        service.confirmThreadIntake(THREAD_ID, command, actor),
      ).rejects.toThrow('audit database unavailable');
      expect(inbox.convertToRfq).not.toHaveBeenCalled();
      expect(audit.rememberEvent).not.toHaveBeenCalled();
    });

    it('creates the handoff in the same transaction when ownership changes', async () => {
      const { service, prisma, handoffs } = harness({
        authUser: {
          findFirst: jest.fn().mockResolvedValue({
            id: OTHER_USER_ID,
            displayName: 'Other Owner',
            rolesJson: ['sales_manager'],
          }),
        },
      });

      const workspace = await service.confirmThreadIntake(
        THREAD_ID,
        { ...command, responsibleUserId: OTHER_USER_ID },
        actor,
      );

      expect(handoffs.createHandoff).toHaveBeenCalledWith(
        expect.objectContaining({
          entityId: workspace.rfq.id,
          toUserId: OTHER_USER_ID,
          controlledTaskId: TASK_ID,
        }),
        { client: prisma, strict: true },
      );
    });
  });

  describe('source link of the thread', () => {
    it.each(['task', 'capture'])(
      'accepts the %s control link written by inbox control and takes the RFQ date from the thread',
      async (kind) => {
        const { service, prisma } = harness();
        const row = await prisma.salesIntakeThread.findFirst();
        delete (row as any).receivedAt;
        row.linkedEntityType = kind;
        row.linkedEntityId = kind === 'task' ? TASK_ID : CAPTURE_ID;
        prisma.salesIntakeThread.findFirst.mockResolvedValue(row);

        const result = await service.confirmThreadIntake(
          row.id,
          command,
          actor,
        );

        expect(result.rfq.receivedAt).toBe(row.createdAt.toISOString());
        expect(prisma.salesRfq.create).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['task', 'capture', 'quotation', 'other-primary', 'source-drift'])(
      'refuses a thread already linked to an unrelated %s',
      async (kind) => {
        const { service, prisma, audit } = harness();
        const row = await prisma.salesIntakeThread.findFirst();
        if (kind === 'other-primary') {
          prisma.captureRecord.findFirst.mockResolvedValue({
            id: CAPTURE_ID,
            controlledTaskId: TASK_ID,
            primaryEntityType: 'quotation',
            primaryEntityId: '80000000-0000-0000-0000-000000000001',
          });
        } else if (kind === 'source-drift') {
          prisma.captureRecord.findFirst
            .mockResolvedValueOnce({
              id: CAPTURE_ID,
              controlledTaskId: TASK_ID,
              primaryEntityType: 'inbox_thread',
              primaryEntityId: row.id,
            })
            .mockResolvedValueOnce(null);
        } else {
          row.linkedEntityType = kind;
          row.linkedEntityId = '80000000-0000-0000-0000-000000000001';
        }
        prisma.salesIntakeThread.findFirst.mockResolvedValue(row);

        await expect(
          service.confirmThreadIntake(row.id, command, actor),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.salesRfq.create).not.toHaveBeenCalled();
        expect(audit.recordEventDurably).not.toHaveBeenCalled();
      },
    );
  });

  describe('retry after the RFQ already exists', () => {
    function harnessWithExistingRfq(
      existingOverrides: Record<string, unknown> = {},
    ) {
      const h = harness({
        authUser: {
          findFirst: jest.fn().mockResolvedValue({
            id: OTHER_USER_ID,
            displayName: 'Other Owner',
            rolesJson: ['sales_manager'],
          }),
        },
      });
      const existing = savedExistingRfq(existingOverrides);
      h.prisma.salesRfq.findFirst.mockResolvedValue(existing);
      return { ...h, existing };
    }
    const retryCommand = { ...command, responsibleUserId: OTHER_USER_ID };

    it('repairs the durable audit event and the handoff without creating a second RFQ', async () => {
      const { service, prisma, audit, handoffs, existing } =
        harnessWithExistingRfq();

      await service.confirmThreadIntake(THREAD_ID, retryCommand, actor);

      expect(prisma.salesRfq.create).not.toHaveBeenCalled();
      expect(audit.recordEventDurably).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'rfq.created_from_reviewed_thread',
          entityId: existing.id,
        }),
        CAPTURE_ID,
        expect.any(Object),
      );
      expect(handoffs.createHandoff).toHaveBeenCalledWith(
        expect.objectContaining({
          entityId: existing.id,
          toUserId: OTHER_USER_ID,
          controlledTaskId: TASK_ID,
        }),
        expect.objectContaining({ strict: true }),
      );
    });

    it('is refused when the saved RFQ belongs to another customer', async () => {
      const { service, audit } = harnessWithExistingRfq({
        requesterCompanyId: '20000000-0000-0000-0000-0000000000ff',
      });

      await expect(
        service.confirmThreadIntake(THREAD_ID, retryCommand, actor),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(audit.recordEventDurably).not.toHaveBeenCalled();
    });
  });

  // The next two tests read the order of statements inside the transaction.
  // They guard two deadlock fixes that only show up under concurrent load; no
  // PostgreSQL spec drives two confirmations against each other yet.
  describe('locking inside the confirmation transaction', () => {
    it('locks the controlled task for update before it allocates the RFQ number or updates the task', async () => {
      const { service, prisma } = harness();

      await service.confirmThreadIntake(THREAD_ID, command, actor);

      const sql = (call: any[]) =>
        Array.isArray(call[0])
          ? call[0].join('?')
          : String(call[0]?.sql ?? call[0]);
      const calls = prisma.$queryRaw.mock.calls;
      const taskLock = calls.findIndex((call: any[]) =>
        sql(call).includes('FROM tasks'),
      );
      expect(taskLock).toBeGreaterThanOrEqual(0);
      expect(sql(calls[taskLock])).toContain('FOR UPDATE');
      expect(
        calls.filter(
          (call: any[]) =>
            sql(call).includes('FROM tasks') && sql(call).includes('FOR SHARE'),
        ),
      ).toHaveLength(0);
      const lockedAt = prisma.$queryRaw.mock.invocationCallOrder[taskLock];
      expect(lockedAt).toBeLessThan(
        prisma.$executeRaw.mock.invocationCallOrder[0],
      );
      expect(lockedAt).toBeLessThan(
        prisma.task.updateMany.mock.invocationCallOrder[0],
      );
    });

    it('checks the source capability in the same transaction and re-reads the link before allocating the RFQ number', async () => {
      const { service, prisma, access } = harness();
      let capabilityChecked = false;
      let linkReread = false;
      access.requireThreadCapabilities.mockImplementationOnce(
        async (_actor, _thread, _caps, tx) => {
          expect(tx).toBe(prisma);
          capabilityChecked = true;
        },
      );
      prisma.salesRfq.findFirst.mockImplementationOnce(async () => {
        expect(capabilityChecked).toBe(true);
        linkReread = true;
        return null;
      });
      prisma.$executeRaw.mockImplementationOnce(async () => {
        expect(capabilityChecked && linkReread).toBe(true);
        return 1;
      });

      await service.confirmThreadIntake(THREAD_ID, command, actor);

      expect(access.requireThreadCapabilities).toHaveBeenCalledWith(
        actor,
        THREAD_ID,
        ['read', 'manage'],
        prisma,
      );
    });
  });
});
