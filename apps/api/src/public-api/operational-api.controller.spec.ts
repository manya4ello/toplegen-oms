import {
  BadRequestException,
  ConflictException,
  type ExecutionContext,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { OperationalApiController } from './operational-api.controller';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-1',
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['sales_manager'],
  permissions: ['tasks.read', 'tasks.write', 'quotation.manage'],
};

function setup() {
  const tasks = {
    getMyTasks: jest.fn(),
    getTask: jest.fn(),
    updateTask: jest.fn().mockResolvedValue({ id: 'task-1' }),
  };
  const quotations = {
    listQuotations: jest.fn().mockResolvedValue([]),
    createQuotation: jest
      .fn()
      .mockResolvedValue({ quotation: { id: 'quotation-1' } }),
    approveQuotation: jest.fn().mockResolvedValue({}),
    rejectQuotationApproval: jest.fn().mockResolvedValue({}),
  };
  const idempotency = {
    run: jest.fn(async (_input: unknown, fn: () => Promise<unknown>) => ({
      response: await fn(),
      replayed: false,
    })),
  };
  const sourcing = {
    getEligibleDemandSuppliers: jest.fn().mockResolvedValue({ lines: [] }),
    createDemandInquiries: jest
      .fn()
      .mockResolvedValue({ operationId: 'operation-1' }),
  };
  const directTrades = {
    list: jest.fn(),
    listPage: jest.fn().mockResolvedValue({
      items: [],
      total: 0,
      limit: 25,
      offset: 50,
      voidedTotal: 0,
    }),
    create: jest.fn().mockResolvedValue({ id: 'trade-1' }),
    void: jest.fn().mockResolvedValue({ id: 'trade-1' }),
    restore: jest.fn().mockResolvedValue({ id: 'trade-1' }),
  };
  const logistics = { listShipments: jest.fn().mockResolvedValue([]) };
  const commitment = { getWorkspace: jest.fn() };
  const procurement = { listPurchaseOrders: jest.fn() };
  const controller = new OperationalApiController(
    tasks as never,
    quotations as never,
    {} as never,
    procurement as never,
    sourcing as never,
    commitment as never,
    directTrades as never,
    logistics as never,
    {} as never,
    {} as never,
    idempotency as never,
  );
  return {
    controller,
    tasks,
    quotations,
    sourcing,
    directTrades,
    idempotency,
    commitment,
    procurement,
    logistics,
  };
}

function permissionContext(
  handler: (...args: never[]) => unknown,
  permissions: AuthUser['permissions'],
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => OperationalApiController,
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        url: '/api/v1/anything',
        user: { ...actor, permissions },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('purchase-order cost and supplier terms follow pricing rights', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const facts = {
    currencyCode: 'EUR',
    totalAmount: 'EUR 120',
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
  };
  const line = {
    id: 'line-1',
    productId: 'p-1',
    quantity: 2,
    unitCost: 60,
    lineTotal: 120,
  };
  const workspace = () => ({
    purchaseOrder: { id, status: 'sent', revision: 2, ...facts },
    lines: [{ ...line }],
    controlledWork: { status: 'waiting' },
  });
  const listItem = () => ({
    id,
    poNo: 'PO-2026-0001',
    status: 'sent',
    ...facts,
    lines: [{ ...line }],
  });
  const reader = (permissions: string[]): AuthUser => ({
    ...actor,
    permissions: ['purchase_order.read', ...permissions],
  });

  it.each([
    ['no pricing rights', [], { cost: false, terms: false }],
    ['cost only', ['pricing.cost.read'], { cost: true, terms: false }],
    [
      'supplier terms only',
      ['pricing.supplier_terms.read'],
      { cost: false, terms: true },
    ],
    [
      'cost and supplier terms',
      ['pricing.cost.read', 'pricing.supplier_terms.read'],
      { cost: true, terms: true },
    ],
  ])('detail and list with %s', async (_label, permissions, sees) => {
    const { controller, commitment, procurement } = setup();
    commitment.getWorkspace.mockResolvedValue(workspace());
    procurement.listPurchaseOrders.mockResolvedValue([listItem()]);
    const principal = reader(permissions);

    const detail = await controller.getPurchaseOrder(id, principal);
    const list = await controller.listPurchaseOrders(
      undefined,
      undefined,
      undefined,
      principal,
    );

    for (const po of [detail.purchaseOrder, list.items[0]]) {
      expect(po).toMatchObject({
        currencyCode: sees.cost ? 'EUR' : null,
        totalAmount: sees.cost ? 'EUR 120' : null,
        paymentTerms: sees.terms ? 'Net 30' : null,
        incoterm: sees.terms ? 'EXW' : null,
      });
    }
    for (const poLine of [detail.lines[0], list.items[0]!.lines[0]]) {
      expect(poLine).toMatchObject({
        id: 'line-1',
        quantity: 2,
        unitCost: sees.cost ? 60 : null,
        lineTotal: sees.cost ? 120 : null,
      });
    }
  });
});

describe('route permissions, enforced by the real permissions guard', () => {
  const sourcingRead = [
    'sales_order.read',
    'companies.read',
    'products.read',
    'purchase_order.read',
  ];
  it.each<[keyof OperationalApiController, string[]]>([
    ['getPurchaseOrder', ['purchase_order.read']],
    ['listPurchaseOrders', ['purchase_order.read']],
    ['listDirectTradeRecords', ['purchase_order.read']],
    ['createDirectTradeRecord', ['purchase_order.write']],
    ['voidDirectTradeRecord', ['purchase_order.write']],
    ['restoreDirectTradeRecord', ['purchase_order.write']],
    ['updateTask', ['tasks.write']],
    ['createQuotation', ['quotation.manage']],
    ['approveQuotation', ['quotation.approve']],
    ['rejectQuotationApproval', ['quotation.approve']],
    ['getEligibleDemandSuppliers', sourcingRead],
    [
      'createDemandSourcingInquiries',
      [...sourcingRead, 'purchase_order.write'],
    ],
  ])('%s needs exactly %j', (handlerName, required) => {
    const guard = new PermissionsGuard(new Reflector());
    const handler = OperationalApiController.prototype[handlerName] as (
      ...args: never[]
    ) => unknown;

    expect(
      guard.canActivate(
        permissionContext(handler, required as AuthUser['permissions']),
      ),
    ).toBe(true);
    for (const missing of required) {
      const without = required.filter(
        (permission) => permission !== missing,
      ) as AuthUser['permissions'];
      expect(() =>
        guard.canActivate(permissionContext(handler, without)),
      ).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'MISSING_PERMISSION',
            missingPermissions: [missing],
          }),
        }),
      );
    }
  });

  it('answers 200, not 201, when creating sourcing inquiries', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        OperationalApiController.prototype.createDemandSourcingInquiries,
      ),
    ).toBe(200);
  });
});

describe('Idempotency-Key handling on mutations', () => {
  const update = (key: string | undefined) =>
    setup().controller.updateTask('task-1', { status: 'waiting' }, actor, key);

  it.each([undefined, '', '   '])('requires a key (%p)', async (key) => {
    await expect(update(key)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' }),
    });
  });

  it('accepts a key of 160 characters and rejects 161', async () => {
    await expect(update('k'.repeat(160))).resolves.toBeDefined();
    await expect(update('k'.repeat(161))).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_INVALID' }),
    });
  });

  it('scopes the ledger entry to tenant, user, key, route and body, with the key trimmed', async () => {
    const { controller, idempotency } = setup();
    await controller.updateTask(
      'task-1',
      { status: 'waiting', waitingReason: 'Supplier reply' },
      actor,
      '  same-submission ',
    );

    expect(idempotency.run).toHaveBeenCalledWith(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: 'same-submission',
        method: 'PATCH',
        path: '/api/v1/tasks/task-1',
        requestBody: { status: 'waiting', waitingReason: 'Supplier reply' },
      },
      expect.any(Function),
    );
  });

  it('marks a replayed response and leaves a first response unmarked', async () => {
    const { controller, idempotency } = setup();
    idempotency.run.mockResolvedValueOnce({
      response: { id: 'task-1', status: 'done' },
      replayed: true,
    });
    await expect(
      controller.updateTask('task-1', { status: 'done' }, actor, 'retry'),
    ).resolves.toEqual({
      id: 'task-1',
      status: 'done',
      idempotentReplay: true,
    });
    await expect(
      controller.updateTask('task-1', { status: 'done' }, actor, 'first'),
    ).resolves.not.toHaveProperty('idempotentReplay');
  });

  it('gives a quotation decision the same trimmed key for its own ledger and keeps approve and reject apart', async () => {
    const { controller, quotations, idempotency } = setup();
    const decision = {
      revisionId: 'revision-2',
      revisionNo: 2,
      reason: 'Within policy',
    };
    await controller.approveQuotation(
      'quotation-1',
      decision,
      actor,
      ' approval-key ',
    );
    await controller.rejectQuotationApproval(
      'quotation-1',
      decision,
      actor,
      ' approval-key ',
    );

    expect(quotations.approveQuotation).toHaveBeenCalledWith(
      'quotation-1',
      decision,
      actor,
      'approval-key',
    );
    expect(idempotency.run.mock.calls.map(([input]) => input.path)).toEqual([
      '/api/v1/quotations/quotation-1/approve',
      '/api/v1/quotations/quotation-1/reject-approval',
    ]);
  });

  it.each([
    [
      'direct-trade creation',
      (c: OperationalApiController) =>
        c.createDirectTradeRecord({} as never, actor, 'k1'),
      'create',
    ],
    [
      'direct-trade voiding',
      (c: OperationalApiController) =>
        c.voidDirectTradeRecord(
          'trade-1',
          { reason: 'Duplicate' } as never,
          actor,
          'k1',
        ),
      'void',
    ],
    [
      'direct-trade restoring',
      (c: OperationalApiController) =>
        c.restoreDirectTradeRecord('trade-1', {} as never, actor, 'k1'),
      'restore',
    ],
  ])(
    'hands the key of %s to the service ledger instead of keeping a second one',
    async (_name, call, method) => {
      const { controller, directTrades, idempotency } = setup();
      await call(controller);
      const forwarded = (directTrades[method as 'create'] as jest.Mock).mock
        .calls[0];
      expect(forwarded[forwarded.length - 1]).toBe('k1');
      expect(idempotency.run).not.toHaveBeenCalled();
    },
  );

  it('hands the key of sourcing inquiries to the sourcing service instead of keeping a second ledger', async () => {
    const { controller, sourcing, idempotency } = setup();
    const body = {
      selections: [
        { supplierCompanyId: 'supplier-1', demandItemIds: ['demand-item-1'] },
      ],
    };
    await controller.createDemandSourcingInquiries(
      'demand-group-1',
      body,
      actor,
      'same-demand-submission',
    );
    expect(sourcing.createDemandInquiries).toHaveBeenCalledWith(
      'demand-group-1',
      body,
      actor,
      'same-demand-submission',
    );
    expect(idempotency.run).not.toHaveBeenCalled();
  });
});

describe('sourcing errors reach the API caller unchanged', () => {
  it("answers 404 for another tenant's demand group", async () => {
    const { controller, sourcing } = setup();
    sourcing.getEligibleDemandSuppliers.mockRejectedValueOnce(
      new NotFoundException('Demand group not found'),
    );

    await expect(
      controller.getEligibleDemandSuppliers('foreign-group', actor),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('keeps the ACTIVE_DEMAND_SOURCING_CYCLE code when a cycle is already running', async () => {
    const { controller, sourcing } = setup();
    sourcing.createDemandInquiries.mockRejectedValueOnce(
      new ConflictException({
        code: 'ACTIVE_DEMAND_SOURCING_CYCLE',
        message: 'An active sourcing cycle already exists',
      }),
    );

    const error = await controller
      .createDemandSourcingInquiries(
        'demand-group-1',
        { selections: [] },
        actor,
        'conflicting-submission',
      )
      .then(
        () => undefined,
        (caught: unknown) => caught as ConflictException,
      );

    expect(error?.getStatus()).toBe(409);
    expect(error?.getResponse()).toMatchObject({
      code: 'ACTIVE_DEMAND_SOURCING_CYCLE',
    });
  });
});

describe('task updates through the public API', () => {
  it.each(['executorType', 'executorId', 'executorName'])(
    'refuse %s, so an agent cannot assign or impersonate an AI executor',
    (field) => {
      const { controller, tasks } = setup();
      expect(() =>
        controller.updateTask(
          'task-1',
          { status: 'waiting', [field]: 'ai' },
          actor,
          'key',
        ),
      ).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'AI_IDENTITY_IMPERSONATION_FORBIDDEN',
            fields: [field],
          }),
        }),
      );
      expect(tasks.updateTask).not.toHaveBeenCalled();
    },
  );

  it('passes only the supported fields to the task service', async () => {
    const { controller, tasks } = setup();
    await controller.updateTask(
      'task-1',
      {
        status: 'waiting',
        waitingReason: 'Supplier reply',
        tenantId: 'other',
        id: 'x',
      },
      actor,
      'key',
    );
    expect(tasks.updateTask).toHaveBeenCalledWith(
      'task-1',
      { status: 'waiting', waitingReason: 'Supplier reply' },
      actor,
    );
  });

  it('refuses an update that contains no supported field', () => {
    const { controller, tasks } = setup();
    expect(() =>
      controller.updateTask('task-1', { tenantId: 'other' }, actor, 'key'),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'TASK_UPDATE_EMPTY' }),
      }),
    );
    expect(tasks.updateTask).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
  ])('lists tasks with includeCompleted=%p as %p', async (raw, expected) => {
    const { controller, tasks } = setup();
    await controller.listMyTasks(actor, raw);
    expect(tasks.getMyTasks).toHaveBeenCalledWith(actor.id, expected);
  });
});

describe('quotation creation through the public API never estimates a price', () => {
  const valid = {
    requesterCompanyName: 'Technoliga',
    currencyCode: 'EUR',
    lines: [
      {
        requestedText: 'QMX-PAL item',
        quantity: 1,
        uom: 'pcs',
        unitPrice: 2460,
      },
    ],
  };

  it('passes explicitly priced lines on, trimmed and tied to the tenant ledger entry', async () => {
    const { controller, quotations, idempotency } = setup();
    const body = {
      requesterCompanyName: '  Technoliga ',
      requesterCompanyId: ' company-1 ',
      currencyCode: ' eur ',
      notes: ' Source: attached quotation ',
      lines: [
        {
          requestedText: ' QMX-PAL item ',
          quantity: 1,
          uom: ' pcs ',
          unitPrice: 2460,
        },
      ],
    };

    await controller.createQuotation(body, actor, 'quotation-create-key');

    const normalized = {
      requesterCompanyName: 'Technoliga',
      requesterCompanyId: 'company-1',
      currencyCode: 'EUR',
      notes: 'Source: attached quotation',
      lines: [
        {
          requestedText: 'QMX-PAL item',
          quantity: 1,
          unitPrice: 2460,
          uom: 'pcs',
        },
      ],
    };
    expect(quotations.createQuotation).toHaveBeenCalledWith(normalized, actor);
    expect(idempotency.run).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'quotation-create-key',
        path: '/api/v1/quotations',
        requestBody: normalized,
      }),
      expect.any(Function),
    );
  });

  it('preserves an unknown quantity on explicitly priced draft lines', async () => {
    const { controller, quotations } = setup();
    await controller.createQuotation({
      requesterCompanyName: 'Synthetic buyer', currencyCode: 'ILS',
      lines: [{ requestedText: 'Item A', unitPrice: 25 }, { requestedText: 'Item B', quantity: null, unitPrice: 15 }],
    }, actor, 'pending-quantity');
    expect(quotations.createQuotation).toHaveBeenCalledWith(expect.objectContaining({
      lines: [{ requestedText: 'Item A', quantity: null, unitPrice: 25 }, { requestedText: 'Item B', quantity: null, unitPrice: 15 }],
    }), actor);
  });

  it('accepts a positive total amount in place of lines', async () => {
    const { controller, quotations } = setup();
    await controller.createQuotation(
      {
        requesterCompanyName: 'Customer',
        currencyCode: 'USD',
        totalAmount: 10,
      },
      actor,
      'key',
    );
    expect(quotations.createQuotation).toHaveBeenCalledWith(
      {
        requesterCompanyName: 'Customer',
        currencyCode: 'USD',
        totalAmount: 10,
      },
      actor,
    );
  });

  it.each([
    [
      'a missing customer name',
      { requesterCompanyName: '  ' },
      'QUOTATION_CUSTOMER_REQUIRED',
    ],
    [
      'a missing currency',
      { currencyCode: undefined },
      'QUOTATION_CURRENCY_REQUIRED',
    ],
    [
      'a currency that is not three letters',
      { currencyCode: 'EURO' },
      'QUOTATION_CURRENCY_REQUIRED',
    ],
    [
      'a currency with digits',
      { currencyCode: 'E1R' },
      'QUOTATION_CURRENCY_REQUIRED',
    ],
    [
      'staff-only RFQ line copying alongside priced input',
      { copyRfqLines: true },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'a line without a price',
      { lines: [{ requestedText: 'Item', quantity: 1 }] },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'a line with a zero price',
      { lines: [{ requestedText: 'Item', quantity: 1, unitPrice: 0 }] },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'a line with a zero quantity',
      { lines: [{ requestedText: 'Item', quantity: 0, unitPrice: 5 }] },
      'QUOTATION_QUANTITY_INVALID',
    ],
    [
      'a line without text',
      { lines: [{ requestedText: '  ', quantity: 1, unitPrice: 5 }] },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'one unpriced line among priced ones',
      { lines: [valid.lines[0], { requestedText: 'Other', quantity: 1 }] },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'neither lines nor a total',
      { lines: undefined },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
    [
      'a zero total and no lines',
      { lines: undefined, totalAmount: 0 },
      'QUOTATION_EXPLICIT_PRICE_REQUIRED',
    ],
  ])('rejects %s before anything is recorded', (_name, override, code) => {
    const { controller, quotations, idempotency } = setup();
    expect(() =>
      controller.createQuotation(
        { ...valid, ...override } as never,
        actor,
        'key',
      ),
    ).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code }) }),
    );
    expect(idempotency.run).not.toHaveBeenCalled();
    expect(quotations.createQuotation).not.toHaveBeenCalled();
  });

  it.each([null, '', ' ', 1, ['rfq-1'], {}])(
    'rejects a supplied invalid manual RFQ link %p',
    (linkedRfqId) => {
      const { controller, quotations, idempotency } = setup();
      expect(() =>
        controller.createQuotation(
          {
            requesterCompanyName: 'Customer',
            currencyCode: 'USD',
            totalAmount: 10,
            linkedRfqId,
          } as never,
          actor,
          'key',
        ),
      ).toThrow(BadRequestException);
      expect(idempotency.run).not.toHaveBeenCalled();
      expect(quotations.createQuotation).not.toHaveBeenCalled();
    },
  );

  it('puts the trimmed RFQ link into the body that the retry check compares', async () => {
    const { controller, idempotency } = setup();
    await controller.createQuotation(
      {
        requesterCompanyName: 'Customer',
        currencyCode: 'USD',
        totalAmount: 10,
        linkedRfqId: ' opaque-rfq ',
      },
      actor,
      'key',
    );
    expect(idempotency.run.mock.calls[0]![0].requestBody).toMatchObject({
      linkedRfqId: 'opaque-rfq',
    });
  });
});

describe('list queries', () => {
  it('turns direct-trade query strings into typed filters and paging, leaving voided records out by default', async () => {
    const { controller, directTrades } = setup();

    await controller.listDirectTradeRecords(
      'TRD-2026',
      'historical_completed',
      undefined,
      'record_asc',
      '25',
      '50',
    );
    expect(directTrades.listPage).toHaveBeenLastCalledWith(
      'TRD-2026',
      'historical_completed',
      false,
      'record_asc',
      25,
      50,
      undefined,
      undefined,
    );

    await controller.listDirectTradeRecords(
      undefined,
      undefined,
      'true',
      undefined,
      undefined,
      undefined,
    );
    expect(directTrades.listPage).toHaveBeenLastCalledWith(
      undefined,
      undefined,
      true,
      undefined,
      50,
      0,
      undefined,
      undefined,
    );
  });

  it('rejects an includeVoided value that is not true or false', async () => {
    const { controller, directTrades } = setup();
    await expect(
      controller.listDirectTradeRecords(undefined, undefined, 'yes'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(directTrades.listPage).not.toHaveBeenCalled();
  });

  it('rejects a shipment direction other than incoming or outgoing', async () => {
    const { controller, logistics } = setup();
    await expect(
      controller.listShipments(undefined, 'sideways'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(logistics.listShipments).not.toHaveBeenCalled();
    await expect(
      controller.listShipments(undefined, 'incoming'),
    ).resolves.toMatchObject({ items: [] });
  });

  it('returns one page of quotations with the total of the whole list', async () => {
    const { controller, quotations } = setup();
    quotations.listQuotations.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: `q-${i}` })),
    );
    const page = await controller.listQuotations(
      undefined,
      undefined,
      undefined,
      '2',
      '1',
    );
    expect(page).toMatchObject({
      total: 5,
      limit: 2,
      offset: 1,
      items: [{ id: 'q-1' }, { id: 'q-2' }],
    });
  });
});
