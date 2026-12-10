import { PublicApiController } from './public-api.controller';
import { CompaniesService } from '../companies/companies.service';
import { IdempotencyService } from '../common/idempotency.service';
import type { AuthUser } from '../auth/auth.types';

const actor = {
  id: 'user-1',
  tenantId: 'tenant-1',
  login: 'sales@example.com',
  displayName: 'Sales User',
  roles: ['sales'],
  permissions: ['rfq.write', 'companies.read'],
} as never;

describe('Public API capture provenance', () => {
  function harness(
    contacts = [
      {
        id: 'contact-1',
        companyId: 'company-1',
        fullName: 'Jane Buyer',
        email: 'jane@example.com',
      },
    ],
  ) {
    const companies = {
      getCompanyWorkspace: jest.fn().mockResolvedValue({
        company: {
          id: 'company-1',
          legalName: 'Acme Ltd',
          displayName: 'Acme',
          countryCode: 'IL',
          taxId: '123',
          manager: 'Jane Manager',
          city: 'Haifa',
          notes: 'Existing note',
          roles: ['customer'],
          isActive: true,
          creditLimit: '1000',
          creditLimitCurrency: 'USD',
          defaultPaymentTerms: 'Net 30',
          defaultIncoterm: 'EXW',
        },
        contacts,
      }),
      listCompanies: jest
        .fn()
        .mockResolvedValue([{ id: 'company-1', displayName: 'Acme' }]),
      createCompany: jest.fn().mockResolvedValue({
        company: { id: 'company-2', displayName: 'QMX-PAL' },
      }),
      updateCompany: jest.fn().mockResolvedValue({
        company: { id: 'company-1', displayName: 'Acme' },
      }),
    };
    const rfqs = {
      getParticipantCorrectionImpact: jest.fn(),
      correctParticipant: jest.fn(),
      confirmReviewedIntake: jest.fn().mockResolvedValue({
        rfq: { id: 'rfq-1', rfqNo: 'RFQ-1' },
        lines: [],
        sourceThread: null,
        linkedQuotations: [],
        timeline: [],
      }),
    };
    const idempotency = {
      run: jest.fn(async (_context: unknown, fn: () => unknown) => ({
        response: await fn(),
        replayed: false,
      })),
    };
    return {
      controller: new PublicApiController(
        companies as never,
        {} as never,
        rfqs as never,
        idempotency as never,
      ),
      rfqs,
      companies,
      idempotency,
    };
  }

  const body = {
    requesterCompanyId: 'company-1',
    requesterCompanyName: 'ignored client label',
    notes: 'Public API source evidence',
    lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
  };

  it('delegates staff correction and impact to the native command with its single receipt', () => {
    const { controller, rfqs, idempotency } = harness();
    const command = { role: 'endCustomer' as const, companyId: 'active-company-id', taxId: '00123', expectedVersion: 2, reason: 'Verified source' };
    controller.getRfqParticipantCorrectionImpact('rfq-id', actor);
    expect(rfqs.getParticipantCorrectionImpact).toHaveBeenCalledWith('rfq-id', actor);
    expect(() => controller.correctRfqParticipant('rfq-id', command, actor)).toThrow();
    expect(rfqs.correctParticipant).not.toHaveBeenCalled();
    controller.correctRfqParticipant('rfq-id', command, actor, 'receipt-key');
    expect(rfqs.correctParticipant).toHaveBeenCalledWith('rfq-id', command, actor, 'receipt-key');
    expect(idempotency.run).not.toHaveBeenCalled();
  });

  it('passes unknown and known line quantities to the native RFQ intake', async () => {
    const { controller, rfqs } = harness();
    await controller.createRfq(actor, { ...body, lines: [{ requestedText: 'Unknown' }, { requestedText: 'Known', quantity: 2 }] }, 'source-quantity');
    expect(rfqs.confirmReviewedIntake.mock.calls[0]?.[0].lines).toMatchObject([{ quantity: null }, { quantity: 2 }]);
  });

  it('passes the authenticated actor to the permission-filtered company workspace reader', async () => {
    const { controller, companies } = harness();

    await controller.getCompany('company-1', actor);

    expect(companies.getCompanyWorkspace).toHaveBeenCalledWith(
      'company-1',
      actor,
    );
  });

  it('records a trusted API-token MCP call as the human acting through MCP', async () => {
    const { controller, rfqs } = harness();

    await controller.createRfq(actor, body, 'submission-1', {
      authContext: { source: 'api_token', tokenName: 'mcp:codex' },
    } as never);

    expect(rfqs.confirmReviewedIntake).toHaveBeenCalledWith(
      expect.objectContaining({
        requesterCompanyId: 'company-1',
        responsibleUserId: actor.id,
        responsibleRoleCode: 'sales',
        nextAction: expect.any(String),
        sourceNotes: 'Public API source evidence',
      }),
      actor,
      'submission-1',
      expect.objectContaining({
        sourceType: 'mcp',
        sourceChannel: 'mcp:public-api',
      }),
    );
  });

  it('creates an idempotent company with safe public defaults', async () => {
    const { controller, companies, idempotency } = harness();

    await controller.createCompany(
      actor,
      { displayName: ' QMX-PAL ', roles: [' Supplier '] },
      'company-create-1',
    );

    expect(companies.createCompany).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'QMX-PAL',
        legalName: '',
        roles: ['supplier'],
        isActive: true,
      }),
      actor,
    );
    expect(idempotency.run).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'company-create-1',
        method: 'POST',
        path: '/api/v1/companies',
      }),
      expect.any(Function),
    );
  });

  it('patches only supplied company fields and preserves the rest', async () => {
    const { controller, companies } = harness();

    await controller.updateCompany(
      actor,
      'company-1',
      { notes: ' Updated by agent ', creditLimit: null },
      'company-update-1',
    );

    expect(companies.updateCompany).toHaveBeenCalledWith(
      'company-1',
      { notes: ' Updated by agent ', creditLimit: null },
      actor,
    );
  });

  it('does not infer MCP provenance for a browser session', async () => {
    const { controller, rfqs } = harness();

    await controller.createRfq(actor, body, 'submission-2', {
      authContext: { source: 'session' },
    } as never);

    expect(rfqs.confirmReviewedIntake).toHaveBeenCalledWith(
      expect.any(Object),
      actor,
      'submission-2',
      expect.objectContaining({
        sourceType: 'offline',
      }),
    );
  });

  it('rejects creation without a client submission key', async () => {
    const { controller, rfqs } = harness();

    await expect(controller.createRfq(actor, body)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' }),
    });
    expect(rfqs.confirmReviewedIntake).not.toHaveBeenCalled();
  });

  it('exact-resolves contact name/email instead of dropping them', async () => {
    const { controller, rfqs } = harness();

    await controller.createRfq(
      actor,
      {
        ...body,
        requesterContactName: ' Jane Buyer ',
        requesterContactEmail: 'JANE@example.com',
      },
      'submission-contact-1',
    );

    expect(rfqs.confirmReviewedIntake).toHaveBeenCalledWith(
      expect.objectContaining({ requesterContactId: 'contact-1' }),
      actor,
      'submission-contact-1',
      expect.any(Object),
    );
  });

  it('rejects an unresolved supplied contact without creating an RFQ', async () => {
    const { controller, rfqs } = harness([]);

    await expect(
      controller.createRfq(
        actor,
        { ...body, requesterContactEmail: 'missing@example.com' },
        'submission-contact-missing',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONTACT_NOT_FOUND' }),
    });
    expect(rfqs.confirmReviewedIntake).not.toHaveBeenCalled();
  });
});

describe('BUG-233 public PATCH stored receipt permissions', () => {
  it('projects completed replay using current permissions without refetch or remutation', async () => {
    const principal: AuthUser = { id: 'synthetic-public-user', tenantId: 'default',
      login: 'fixture@example.test', displayName: 'Fixture', roles: ['director'],
      permissions: ['companies.read', 'companies.write', 'rfq.read', 'quotation.read',
        'sales_order.read', 'purchase_order.read', 'balances.read'] };
    const prisma = { connectionEnabled: false } as never;
    const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
    const companies = new CompaniesService(prisma, audit as never,
      { getTenantId: () => 'default' } as never);
    const original = await companies.createCompany({ legalName: 'Fixture Ltd',
      displayName: 'Fixture', countryCode: 'IL', taxId: 'SYNTHETIC', manager: 'Manager',
      city: 'Haifa', notes: 'Initial', roles: ['customer'], isActive: true }, principal);
    original.salesContext = { activeRfqs: 7, openQuotations: 8, openSalesOrders: 9 };
    original.procurementContext = { activePurchaseOrders: 10, supplierOffersPending: 11 };
    original.balances = { receivables: '1200', payables: '340' };
    const controller = new PublicApiController(companies, {} as never, {} as never,
      new IdempotencyService(prisma));
    const rawBody = { notes: ' Receipt note ' };
    const first = await controller.updateCompany(principal, original.company.id, rawBody, 'receipt-key');
    expect(first.salesContext).toEqual(original.salesContext);
    expect(first.balances).toEqual(original.balances);
    await companies.updateCompany(original.company.id,
      { notes: 'Later committed edit' } as never, principal);
    const historical = JSON.parse(JSON.stringify(first));
    const read = jest.spyOn(companies, 'getCompanyWorkspace');
    const write = jest.spyOn(companies, 'updateCompany');
    audit.recordEvent.mockClear();
    const reduced: AuthUser = { ...principal, roles: ['sales_manager'],
      permissions: ['companies.read', 'companies.write'] };
    const replay = await controller.updateCompany(reduced, original.company.id, rawBody, 'receipt-key');
    expect(replay).toEqual({ ...historical, salesContext: {}, procurementContext: {},
      balances: {}, idempotentReplay: true });
    expect(replay.company.notes).toBe('Receipt note');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
    await expect(controller.updateCompany(reduced, original.company.id,
      { notes: 'Receipt note' }, 'receipt-key')).rejects.toMatchObject({ status: 409 });
    expect((await companies.getCompanyWorkspace(original.company.id)).company.notes)
      .toBe('Later committed edit');
  });
});