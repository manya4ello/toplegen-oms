import { BadRequestException } from '@nestjs/common';
import { ApiActionService } from './api-action.service';
import type { AuthUser } from '../auth/auth.types';
import type { ConfirmCreateRfqResponse } from './api-action.types';

describe('ApiActionService', () => {
  const actor: AuthUser = {
    id: 'user-1',
    login: 'alice',
    displayName: 'Alice',
    email: 'alice@example.com',
    roles: ['sales_manager'],
    permissions: ['rfq.write', 'companies.read'],
    tenantId: 'tenant-a',
  };

  const companyCandidate = {
    id: 'company-1',
    type: 'company' as const,
    label: 'Kestrel Technology',
    secondaryLabel: 'Kestrel Technology Ltd',
    relevance: 100,
    reason: 'exact displayName match',
    href: '/app/companies/company-1',
  };

  function makeService(overrides?: {
    resolveCompany?: jest.Mock;
    confirmReviewedIntake?: jest.Mock;
    contacts?: Array<{
      id: string;
      companyId: string;
      fullName: string;
      email: string;
    }>;
  }) {
    const idempotencyMemory = new Map<string, ConfirmCreateRfqResponse>();
    const entityResolver = {
      resolveCompany:
        overrides?.resolveCompany ??
        jest.fn().mockResolvedValue({
          status: 'exact',
          code: 'COMPANY_RESOLVED',
          message: 'company resolved',
          entityType: 'company',
          query: { name: 'Kestrel Technology' },
          resolved: companyCandidate,
          candidates: [companyCandidate],
          suggestedActions: ['use_resolved_entity'],
        }),
    };
    const companiesService = {
      getCompanyWorkspace: jest.fn().mockResolvedValue({
        company: { id: 'company-1', displayName: 'Kestrel Technology' },
        contacts: overrides?.contacts ?? [],
      }),
      listCompanies: jest.fn(),
    };
    const confirmReviewedIntake =
      overrides?.confirmReviewedIntake ??
      jest.fn().mockReturnValue({
        rfq: {
          id: 'rfq-1',
          rfqNo: 'RFQ-2026-0001',
          requesterCompanyId: 'company-1',
          requesterCompanyName: 'Kestrel Technology',
        },
        lines: [],
        sourceThread: null,
        linkedQuotations: [],
        timeline: [],
      });
    const rfqsService = { confirmReviewedIntake };
    const idempotencyService = {
      run: jest.fn(
        async (
          context: { key?: string },
          fn: () => Promise<ConfirmCreateRfqResponse>,
        ) => {
          const key = context.key?.trim();
          if (!key) {
            return { response: await fn(), replayed: false };
          }
          if (idempotencyMemory.has(key)) {
            return { response: idempotencyMemory.get(key), replayed: true };
          }
          const response = await fn();
          idempotencyMemory.set(key, response);
          return { response, replayed: false };
        },
      ),
    };

    return {
      service: new ApiActionService(
        entityResolver as never,
        companiesService as never,
        rfqsService as never,
        idempotencyService as never,
      ),
      entityResolver,
      confirmReviewedIntake,
      idempotencyService,
    };
  }

  it('exact-resolves a supplied contact name and email into the prepared plan', async () => {
    const { service } = makeService({
      contacts: [
        {
          id: 'contact-1',
          companyId: 'company-1',
          fullName: 'Jane Buyer',
          email: 'jane@example.com',
        },
      ],
    });

    const result = await service.prepareCreateRfq(
      {
        requesterCompanyName: 'Kestrel Technology',
        requesterContactName: ' Jane Buyer ',
        requesterContactEmail: 'JANE@example.com',
        lines: [{ requestedText: '10 pcs ABC' }],
      },
      actor,
    );

    expect(result).toMatchObject({
      status: 'needs_confirmation',
      plan: {
        requesterContactId: 'contact-1',
        requesterContactName: 'Jane Buyer',
        requesterContactEmail: 'jane@example.com',
        lines: [{ quantity: null, uom: 'pcs' }],
      },
    });
  });

  it('requires clarification when a supplied contact name is ambiguous', async () => {
    const confirmReviewedIntake = jest.fn();
    const { service } = makeService({
      confirmReviewedIntake,
      contacts: [
        {
          id: 'contact-1',
          companyId: 'company-1',
          fullName: 'Jane Buyer',
          email: 'jane.one@example.com',
        },
        {
          id: 'contact-2',
          companyId: 'company-1',
          fullName: 'Jane Buyer',
          email: 'jane.two@example.com',
        },
      ],
    });

    const prepared = await service.prepareCreateRfq(
      {
        requesterCompanyName: 'Kestrel Technology',
        requesterContactName: 'Jane Buyer',
        lines: [{ requestedText: '10 pcs ABC' }],
      },
      actor,
    );

    expect(prepared).toMatchObject({
      status: 'needs_clarification',
      code: 'AMBIGUOUS_CONTACT',
      plan: null,
    });
    expect(confirmReviewedIntake).not.toHaveBeenCalled();
  });

  it('prepare returns structured COMPANY_NOT_FOUND without creating an RFQ', async () => {
    const resolveCompany = jest.fn().mockResolvedValue({
      status: 'not_found',
      code: 'COMPANY_NOT_FOUND',
      message: 'company not found',
      entityType: 'company',
      query: { name: 'Unknown Co' },
      resolved: null,
      candidates: [],
      suggestedActions: ['create_company'],
    });
    const confirmReviewedIntake = jest.fn();
    const { service } = makeService({
      resolveCompany,
      confirmReviewedIntake,
    });

    const result = await service.prepareCreateRfq(
      {
        requesterCompanyName: 'Unknown Co',
        lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
      },
      actor,
    );

    expect(result).toMatchObject({
      status: 'needs_clarification',
      code: 'COMPANY_NOT_FOUND',
      confirmationRequired: false,
      suggestedActions: ['create_company'],
    });
    expect(confirmReviewedIntake).not.toHaveBeenCalled();
  });

  it('prepare returns a confirmation plan and does not mutate', async () => {
    const confirmReviewedIntake = jest.fn();
    const { service } = makeService({ confirmReviewedIntake });

    const result = await service.prepareCreateRfq(
      {
        requesterCompanyName: 'Kestrel Technology',
        lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
      },
      actor,
    );

    expect(result.status).toBe('needs_confirmation');
    expect(result.resolved?.company.id).toBe('company-1');
    expect(result.plan).toMatchObject({
      action: 'rfq.create',
      requesterCompanyId: 'company-1',
      requesterCompanyName: 'Kestrel Technology',
    });
    expect(confirmReviewedIntake).not.toHaveBeenCalled();
  });

  it('confirm requires explicit confirmation', async () => {
    const { service, confirmReviewedIntake } = makeService();

    await expect(
      service.confirmCreateRfq(
        {
          requesterCompanyName: 'Kestrel Technology',
          lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(confirmReviewedIntake).not.toHaveBeenCalled();
  });

  it('confirm uses Idempotency-Key to avoid duplicate RFQs', async () => {
    const confirmReviewedIntake = jest.fn().mockReturnValue({
      rfq: {
        id: 'rfq-1',
        rfqNo: 'RFQ-2026-0001',
        requesterCompanyId: 'company-1',
        requesterCompanyName: 'Kestrel Technology',
      },
      lines: [],
      sourceThread: null,
      linkedQuotations: [],
      timeline: [],
    });
    const { service } = makeService({ confirmReviewedIntake });
    const input = {
      confirmed: true,
      requesterCompanyName: 'Kestrel Technology',
      lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
    };

    const first = await service.confirmCreateRfq(
      input,
      actor,
      'rfq-abc-1',
      'mcp',
    );
    const second = await service.confirmCreateRfq(
      input,
      actor,
      'rfq-abc-1',
      'mcp',
    );

    expect(first.item.id).toBe('rfq-1');
    expect(second).toMatchObject({
      item: { id: 'rfq-1' },
      idempotentReplay: true,
    });
    expect(confirmReviewedIntake).toHaveBeenCalledTimes(1);
    expect(confirmReviewedIntake).toHaveBeenCalledWith(
      expect.objectContaining({
        requesterCompanyId: 'company-1',
        responsibleUserId: actor.id,
        responsibleRoleCode: 'sales_manager',
        nextAction: expect.any(String),
        sourceNotes: expect.any(String),
      }),
      actor,
      'rfq-abc-1',
      expect.objectContaining({
        sourceType: 'mcp',
        sourceChannel: 'mcp:ai-confirm:rfq',
      }),
    );
  });

  it('rejects confirmed mutations without a client submission key', async () => {
    const { service, confirmReviewedIntake } = makeService();

    await expect(
      service.confirmCreateRfq(
        {
          confirmed: true,
          requesterCompanyName: 'Kestrel Technology',
          lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
        },
        actor,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' }),
    });
    expect(confirmReviewedIntake).not.toHaveBeenCalled();
  });
});
