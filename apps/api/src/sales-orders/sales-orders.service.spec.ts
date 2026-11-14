import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SalesOrdersService } from './sales-orders.service';
import { directOrderLegacyRequestHash } from './sales-order-direct-operation';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import type { SalesOrderRecord } from './sales-orders.seed';
import type { AuthUser } from '../auth/auth.types';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '33333333-3333-4333-8333-333333333333';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const PRODUCT_ID = '55555555-5555-4555-8555-555555555555';

const actor: AuthUser = {
  id: 'user-1',
  login: 'admin',
  displayName: 'Admin User',
  roles: ['admin'],
  permissions: [],
  tenantId: 'default',
};

/** The quotation the conversion tests start from: accepted, current revision 1, one line. */
function acceptedQuotation() {
  return {
    quotation: {
      id: 'qt-001',
      quotationNo: 'QT-001',
      status: 'sent',
      currentRevisionNo: 1,
      requesterCompanyName: 'TestCo',
      requesterCompanyId: COMPANY_A,
      responsibleUser: 'agent',
      validUntil: '2026-12-31',
      linkedRfqNo: 'RFQ-001',
      documentLegalStatus: {
        documentStatusLegal: 'accepted',
        documentAcceptedBy: 'buyer@example.test',
        documentAcceptanceMethod: 'email_reply',
      } as { documentStatusLegal: string; documentAcceptedBy?: string; documentAcceptanceMethod?: string },
    },
    currentRevision: {
      revisionId: 'qt-001-r1',
      revisionNo: 1,
      status: 'sent',
      currencyCode: 'USD',
      validUntil: '2026-12-31',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      totalAmount: 'USD 500.00',
      participants: undefined as unknown,
      lines: [
        {
          id: 'qt-line-1',
          productId: PRODUCT_ID,
          requestedText: 'Widget A',
          productName: 'Widget',
          quantity: 5,
          uom: 'pcs',
          unitPrice: 'USD 100.00',
          lineTotal: 'USD 500.00',
        },
      ],
    },
    linkedRfq: { id: 'rfq-1', rfqNo: 'RFQ-001', status: 'open' },
    linkedSalesOrder: null,
  };
}

/** What the service sees through its collaborators; every case gets fresh mocks. */
function build() {
  const prisma: Record<string, any> = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
  };
  const audit = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const alerts = {
    createAlert: jest.fn().mockResolvedValue(undefined),
    resolveByEntity: jest.fn().mockResolvedValue(undefined),
  };
  const landedCost = { refreshOrderMargins: jest.fn().mockResolvedValue(undefined) };
  const handoffs = {
    createHandoff: jest.fn().mockResolvedValue(null),
    cancelPendingForEntity: jest.fn().mockResolvedValue(0),
  };
  const quotations = {
    source: acceptedQuotation(),
    getConversionSource: jest.fn(async () => ({
      ...quotations.source,
      currentRevisionSnapshotHash: quotationRevisionSnapshotHash(quotations.source.currentRevision as never),
    })),
    publishCommittedQuotation: jest.fn(),
    persistSalesOrderLinkTx: jest.fn().mockResolvedValue(undefined),
    applySalesOrderLinkToCache: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SalesOrdersService(
    prisma as never,
    quotations as never,
    audit as never,
    landedCost as never,
    alerts as never,
    { getTenantId: () => 'default' } as never,
    { notifyOrderStatusChange: jest.fn().mockResolvedValue(undefined) } as never,
    handoffs as never,
  );
  return { service, prisma, audit, alerts, landedCost, handoffs, quotations };
}

/** The database row an in-memory order record would be stored as. */
function persistedRow(record: SalesOrderRecord) {
  return {
    ...record.order,
    tenantId: 'default',
    responsibleUserName: record.order.responsibleUser,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    sourceIssuedAt: null,
    pricesLockedAt: null,
    approvalContextJson: record.order.approvalContext ?? null,
    commitmentSnapshotJson: record.order.commitmentSnapshot ?? null,
    linesJson: record.lines,
    fulfillmentJson: record.fulfillment,
    linkedQuotationJson: null,
    linkedShipmentsJson: [],
    timelineJson: record.timeline,
  };
}

let sequence = 0;

/** A complete direct-order request; each call gets its own source document and key. */
function directInput(over: Record<string, unknown> = {}) {
  sequence += 1;
  return {
    customerCompanyName: 'TestCo',
    customerCompanyId: COMPANY_A,
    responsibleUser: 'Admin User',
    responsibleUserId: OWNER_ID,
    currencyCode: 'USD',
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    sourceType: 'manual_commitment',
    sourceReference: `PO-CUSTOMER-${sequence}`,
    approvalContext: { decision: 'not_required', reason: 'Standard contracted terms' },
    lines: [{ requestedText: 'Widget A', quantity: 5, uom: 'pcs', unitPrice: 100 }],
    ...over,
  } as any;
}

describe('SalesOrdersService', () => {
  let h: ReturnType<typeof build>;
  let service: SalesOrdersService;

  /** A draft order, made the way an operator makes one. */
  const draft = (over: Record<string, unknown> = {}) => service.createDirect(directInput(over), actor, `key-${++sequence}`);
  /** A confirmed order with locked prices. */
  const confirmed = async (over: Record<string, unknown> = {}) => {
    const created = await draft(over);
    return service.confirmOrder(created.order.id, actor);
  };

  beforeEach(() => {
    h = build();
    service = h.service;
  });

  describe('order numbers', () => {
    it('takes the next exact sequence of this tenant and year, ignoring other years and suffixed numbers', async () => {
      const year = new Date().getFullYear();
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        salesOrder: {
          findMany: jest.fn().mockResolvedValue([
            { orderNo: `SO-${year}-0002` },
            { orderNo: `SO-${year}-9007199254740993` },
            { orderNo: `SO-${year}-9007199254740999-old` },
            { orderNo: `SO-${year - 1}-9999` },
          ]),
        },
      };

      await expect(service.allocateSalesOrderNoTx(tx as never)).resolves.toBe(`SO-${year}-9007199254740994`);
      expect(tx.salesOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 'default', orderNo: { startsWith: `SO-${year}-` } } }),
      );
    });
  });

  describe('reading orders', () => {
    it('lists orders by status, by customer and by free text, and unfiltered when nothing is asked', async () => {
      const first = await draft({ customerCompanyName: 'Zebra Tools', lines: [{ requestedText: 'Needle Z', quantity: 1, unitPrice: 10 }] });
      const second = await draft({ customerCompanyId: COMPANY_B, customerCompanyName: 'Other Buyer' });
      await service.confirmOrder(first.order.id, actor);
      const ids = async (...filters: [string?, string?, string?]) => (await service.listSalesOrders(...filters)).map((order) => order.id);

      expect(await ids()).toEqual(expect.arrayContaining([first.order.id, second.order.id]));
      expect(await ids(undefined, 'confirmed')).toContain(first.order.id);
      expect(await ids(undefined, 'confirmed')).not.toContain(second.order.id);
      expect(await ids(undefined, 'nonexistent_status')).toEqual([]);
      expect(await ids(undefined, undefined, COMPANY_B)).toEqual([second.order.id]);
      expect(await ids('needle z')).toEqual([first.order.id]);
      expect(await ids('ZEBRA')).toEqual([first.order.id]);
      expect(await ids(first.order.orderNo.toLowerCase())).toEqual([first.order.id]);
    });

    it.each([
      ['an order of a known customer', true, COMPANY_A],
      ['an order with no customer id', false, null],
    ])('tells the customer id of %s', async (_name, created, expected) => {
      // The seeded demo orders are the only ones that carry no customer id.
      const seeded = (await service.listSalesOrders()).find((order) => !order.companyId);
      if (!created) expect(seeded).toBeDefined();
      const id = created ? (await draft()).order.id : seeded!.id;

      await expect(service.getCompanyIdForOrder(id)).resolves.toBe(expected);
    });

    it('has no customer for an unknown order', async () => {
      await expect(service.getCompanyIdForOrder('unknown')).resolves.toBeNull();
    });

    it('opens an existing order and refuses an unknown one', async () => {
      const created = await draft();

      expect((await service.getSalesOrderWorkspace(created.order.id)).order.id).toBe(created.order.id);
      await expect(service.getSalesOrderWorkspace('no-such-id')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('reads only this tenant\'s order by id when the database is connected', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      h.prisma.connectionEnabled = true;
      h.prisma.salesOrder = { findMany };

      await expect(service.getSalesOrderWorkspace('so-tenant-bounded')).rejects.toBeInstanceOf(NotFoundException);

      expect(findMany).toHaveBeenCalledWith({ where: { tenantId: 'default', id: 'so-tenant-bounded' } });
    });

    describe('a dealer\'s clients', () => {
      /** An order converted from a quotation that names the dealer as buyer and `endCustomer` as the end customer. */
      async function orderFor(quotationId: string, dealerCompanyId: string, endCustomer: string) {
        const source = acceptedQuotation();
        source.quotation.id = quotationId;
        source.quotation.quotationNo = quotationId.toUpperCase();
        const party = (name: string, companyId: string) => ({ companyId, name });
        source.currentRevision.participants = {
          schemaVersion: 1,
          scheme: 'dealer_sale',
          dealer: party('Dealer', dealerCompanyId),
          endCustomer: party(endCustomer, COMPANY_B),
          quoteRecipient: party('Dealer', dealerCompanyId),
          buyerPayer: party('Dealer', dealerCompanyId),
          shipTo: party('Dealer', dealerCompanyId),
          pricingParty: party('Dealer', dealerCompanyId),
        };
        h.quotations.source = source;
        return service.createFromQuotation(quotationId, actor, undefined, {
          revisionId: source.currentRevision.revisionId,
          revisionNo: source.currentRevision.revisionNo,
          revisionSnapshotHash: quotationRevisionSnapshotHash(source.currentRevision as never),
        });
      }

      it('groups the dealer\'s orders by end customer', async () => {
        await orderFor('qt-a1', COMPANY_A, 'ClientA');
        await orderFor('qt-a2', COMPANY_A, 'ClientA');
        await orderFor('qt-b1', COMPANY_A, 'ClientB');
        await orderFor('qt-x1', COMPANY_B, 'ClientOfAnotherDealer');

        const { clients } = await service.getMyClientsForDealer(COMPANY_A);
        const clientA = clients.find((client) => client.endCustomerName === 'ClientA');

        expect(clients.map((client) => [client.endCustomerName, client.ordersCount]).sort()).toEqual([
          ['ClientA', 2],
          ['ClientB', 1],
        ]);
        expect(clientA?.orders).toHaveLength(2);
        expect(clientA?.orders.map((order) => order.status)).toEqual(['draft', 'draft']);
      });

      it('has no clients for a dealer with no orders', async () => {
        await expect(service.getMyClientsForDealer('dealer-nobody')).resolves.toEqual({ clients: [] });
      });
    });
  });

  describe('creating a direct order', () => {
    it.each(['customerCompanyId', 'responsibleUserId', 'sourceType', 'sourceReference', 'approvalContext'])(
      'refuses a direct order without %s',
      async (field) => {
        await expect(
          service.createDirect(directInput({ [field]: undefined }), actor, 'key-missing-evidence'),
        ).rejects.toBeInstanceOf(BadRequestException);
      },
    );

    it('refuses a line with a zero unit price', async () => {
      await expect(
        service.createDirect(
          directInput({ lines: [{ requestedText: 'Widget A', quantity: 5, uom: 'pcs', unitPrice: 0 }] }),
          actor,
          'key-zero-price',
        ),
      ).rejects.toThrow('Every line requires text, positive quantity and positive unitPrice');
    });

    it.each([
      ['a customer PO source type', { sourceType: 'customer_purchase_order' }],
      ['a caller-supplied source digest', { sourceDocumentHash: 'a'.repeat(64) }],
    ])('keeps %s on the file-backed import path', async (_name, patch) => {
      const before = (await service.listSalesOrders()).length;

      await expect(service.createDirect(directInput(patch), actor, 'key-generic-forgery')).rejects.toThrow(
        /customer PO import flow/i,
      );

      expect(await service.listSalesOrders()).toHaveLength(before);
    });

    it('stores the explicit origin, owner, source and approval context of a direct order', async () => {
      const input = directInput();

      const workspace = await service.createDirect(input, actor, 'key-direct-origin');

      expect(workspace.order).toMatchObject({
        status: 'draft',
        companyId: input.customerCompanyId,
        responsibleUserId: input.responsibleUserId,
        origin: 'direct',
        sourceType: input.sourceType,
        sourceReference: input.sourceReference,
        approvalContext: input.approvalContext,
        totalAmount: 'USD 500.00',
      });
      expect(workspace.linkedQuotation).toBeNull();
      expect(workspace.lines[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });

    it('keeps the external source issue date apart from the promised date', async () => {
      const workspace = await service.createDirect(
        directInput({ promisedDate: '2026-10-01', sourceIssuedAt: '2026-09-22' }),
        actor,
        'key-source-issued-date',
      );

      expect(workspace.order.sourceIssuedAt).toBe('2026-09-22');
      expect(workspace.order.promisedDate).toBe('2026-10-01');
    });

    it('binds an approved commitment to the authenticated actor, not to a name the caller typed', async () => {
      const workspace = await service.createDirect(
        directInput({
          approvalContext: {
            decision: 'approved',
            reason: 'Commercial exception approved',
            approvedByUserId: '33333333-3333-4333-8333-333333333333',
            approvedByName: 'Spoofed approver',
          },
        }),
        actor,
        'key-approved-commitment',
      );

      expect(workspace.order.approvalContext).toMatchObject({
        decision: 'approved',
        reason: 'Commercial exception approved',
        approvedByUserId: actor.id,
        approvedByName: actor.displayName,
      });
    });

    it('audits the creation and hands the order to its owner', async () => {
      const workspace = await service.createDirect(directInput(), actor, 'key-audit');

      expect(h.audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'sales_order.created_direct', entityId: workspace.order.id, entityLabel: workspace.order.orderNo }),
      );
      expect(h.handoffs.createHandoff).toHaveBeenCalledWith(
        expect.objectContaining({ entityId: workspace.order.id, entityLabel: workspace.order.orderNo, toUserName: 'Admin User' }),
      );
    });

    it('keeps the source file digest of an imported customer PO internal', async () => {
      const sourceDocumentHash = 'a'.repeat(64);

      const workspace = await service.createCustomerPoImportDraft(
        directInput({ sourceType: 'customer_purchase_order', sourceIssuedAt: '2026-09-22', sourceDocumentHash }),
        actor,
        'key-source-document-hash',
      );

      expect(workspace.order).not.toHaveProperty('sourceDocumentHash');
      expect((await service.getSalesOrderWorkspace(workspace.order.id)).order).not.toHaveProperty('sourceDocumentHash');
      expect(await service.listSalesOrders()).not.toContainEqual(expect.objectContaining({ sourceDocumentHash }));
    });

    describe('repeating a request', () => {
      /** The same request typed again later: same document, a new key unless stated. */
      const sameRequest = (over: Record<string, unknown> = {}) => directInput({ sourceReference: 'PO-96043195', ...over });
      const create = (input: unknown, key: string) => service.createDirect(input as never, actor, key);
      const countOrders = async () => (await service.listSalesOrders(undefined, undefined, COMPANY_A)).length;

      it('refuses a create with no Idempotency-Key, which could never be replayed', async () => {
        await expect(service.createDirect(sameRequest(), actor)).rejects.toThrow(BadRequestException);
      });

      it('answers the same request with the first order, whether the key repeats or is new, and whatever the presentation', async () => {
        const first = await create(sameRequest(), 'attempt-1');

        const sameKey = await create(sameRequest(), 'attempt-1');
        const freshKey = await create(sameRequest(), 'attempt-2');
        const retypedPresentation = await create(sameRequest({ customerCompanyName: 'TestCo Ltd', notes: 'typed later' }), 'attempt-3');

        for (const replay of [sameKey, freshKey, retypedPresentation]) {
          expect(replay.order.id).toBe(first.order.id);
          expect(replay.order.orderNo).toBe(first.order.orderNo);
          expect((replay as { replayed?: boolean }).replayed).toBe(true);
        }
        expect(await countOrders()).toBe(1);
      });

      it.each([
        ['the key is reused for different lines', { lines: [{ requestedText: 'Widget A', quantity: 99, uom: 'pcs', unitPrice: 100 }] }, 'attempt-1', 'IDEMPOTENCY_CONFLICT'],
        ['the key is reused with another approval reason', { approvalContext: { decision: 'not_required', reason: 'A different approval rationale' } }, 'attempt-1', 'IDEMPOTENCY_CONFLICT'],
        ['a fresh key brings different lines for a known document', { lines: [{ requestedText: 'Widget A', quantity: 99, uom: 'pcs', unitPrice: 100 }] }, 'attempt-2', 'SALES_ORDER_SOURCE_CONFLICT'],
      ])('refuses when %s', async (_name, patch, key, code) => {
        const first = await create(sameRequest(), 'attempt-1');

        await expect(create(sameRequest(patch), key)).rejects.toMatchObject({
          response: {
            code,
            ...(code === 'SALES_ORDER_SOURCE_CONFLICT' ? { salesOrderId: first.order.id, orderNo: first.order.orderNo } : {}),
          },
        });
        expect(await countOrders()).toBe(1);
      });

      it('refuses, naming the order, a known document that has no request fingerprint to compare', async () => {
        const first = await create(sameRequest(), 'attempt-1');
        (service as any).directOrderOperations.clear();

        await expect(create(sameRequest(), 'fresh-attempt')).rejects.toMatchObject({
          response: { code: 'SALES_ORDER_SOURCE_DUPLICATE', salesOrderId: first.order.id, orderNo: first.order.orderNo },
        });
        expect(await countOrders()).toBe(1);
      });

      it('replays a request fingerprinted before approval reasons counted only while the saved reason matches', async () => {
        const first = await create(sameRequest(), 'attempt-1');
        const [operation] = [...(service as any).directOrderOperations.values()] as Array<{ requestHash: string }>;
        operation!.requestHash = directOrderLegacyRequestHash(sameRequest() as never);

        expect(((await create(sameRequest(), 'attempt-1')) as { replayed?: boolean }).replayed).toBe(true);
        expect((await create(sameRequest(), 'attempt-2')).order.id).toBe(first.order.id);
        await expect(
          create(sameRequest({ approvalContext: { decision: 'not_required', reason: 'Changed rationale' } }), 'attempt-3'),
        ).rejects.toMatchObject({ response: { code: 'SALES_ORDER_SOURCE_CONFLICT' } });
        expect(await countOrders()).toBe(1);
      });

      it.each([
        ['the same document typed with padding and another case', { sourceReference: '  po   96043195 ' }, true],
        ['a hyphenated number', { sourceReference: '96-043-195' }, false],
        ['another customer\'s document with the same number', { customerCompanyId: COMPANY_B }, false],
        ['the same number from another kind of source', { sourceType: 'import' }, false],
      ])('treats %s as %s', async (_name, patch, sameDocument) => {
        const first = await create(sameRequest({ sourceReference: 'PO 96043195' }), 'attempt-1');

        const other = await create(sameRequest({ sourceReference: 'PO 96043195', ...patch }), 'attempt-2');

        expect(other.order.id === first.order.id).toBe(sameDocument);
      });

      it('refuses a source reference that is only whitespace', async () => {
        await expect(create(sameRequest({ sourceReference: '   ' }), 'attempt-1')).rejects.toThrow(BadRequestException);
      });

      // Needs two private seams (the commit step and the tenant cache), so it stays in its original form:
      // there is no public way to make a replay publish the order into the cache before its creator resumes.
      it('does not cache an order twice when a replay already published it before its creator resumes', async () => {
        const commitDirectOrder = jest
          .spyOn(service as any, 'commitDirectOrder')
          .mockImplementation(async (args: any) => {
            (await (service as any).getSalesOrders()).unshift(structuredClone(args.order));
            return null;
          });

        const created = await create(sameRequest(), 'attempt-cache-race');

        expect((await service.listSalesOrders()).filter((order) => order.id === created.order.id)).toHaveLength(1);
        expect(commitDirectOrder).toHaveBeenCalledTimes(1);
      });

      it('recognises a customer PO import by its own source type and replays the same PO', async () => {
        const genericImport = await create(sameRequest({ sourceType: 'import' }), 'generic-import');
        const poInput = sameRequest({ sourceType: 'customer_purchase_order', sourceIssuedAt: '2026-09-20', sourceDocumentHash: 'a'.repeat(64) });

        const customerPo = await service.createCustomerPoImportDraft(poInput, actor, 'customer-po-1');
        const replay = await service.createCustomerPoImportDraft(poInput, actor, 'customer-po-2');

        expect(customerPo.order.id).not.toBe(genericImport.order.id);
        expect(replay.order.id).toBe(customerPo.order.id);
        expect((replay as { replayed?: boolean }).replayed).toBe(true);
      });

      /**
       * A stand-in for the connected database: the tables the decision reads, answering the
       * filters the service sends. Duplicate and number rules that need real rows and locks are
       * run on PostgreSQL in sales-order-direct-creation.pg.spec.ts.
       */
      describe('with the database connected', () => {
        function database(options: {
          existingOrder?: SalesOrderRecord;
          existingOperation?: { requestHash: string; salesOrderId: string };
          existingOrderRequestHash?: string;
          persisted?: unknown[];
          products?: Array<{ id: string; defaultName: string; isActive: boolean; tenantId?: string }>;
          latestOrderNo?: string;
        } = {}) {
          const rows: any[] = [];
          const tx: Record<string, any> = {
            $executeRaw: jest.fn().mockResolvedValue(undefined),
            $queryRaw: jest.fn().mockResolvedValue([]),
            crmCompany: {
              findFirst: jest.fn(async ({ where }: any) => (where.tenantId === 'default' && where.id === COMPANY_A ? { id: COMPANY_A } : null)),
            },
            salesOrderDirectOperation: {
              findUnique: jest.fn().mockResolvedValue(options.existingOperation ?? null),
              findFirst: jest.fn().mockResolvedValue(options.existingOrderRequestHash ? { requestHash: options.existingOrderRequestHash } : null),
              create: jest.fn().mockResolvedValue(undefined),
              upsert: jest.fn().mockResolvedValue(undefined),
            },
            salesOrder: {
              findFirst: jest.fn(async ({ where }: any) => {
                const existing = options.existingOrder?.order;
                if (existing && (!where.sourceType || where.sourceType === existing.sourceType)) {
                  return { id: existing.id, orderNo: existing.orderNo, approvalContextJson: existing.approvalContext ?? null };
                }
                return null;
              }),
              findMany: jest.fn(async (args: any) =>
                args.select ? (options.latestOrderNo ? [{ orderNo: options.latestOrderNo }] : []) : [...(options.persisted ?? []), ...rows].map((row) => structuredClone(row)),
              ),
              findUnique: jest.fn().mockResolvedValue(null),
              create: jest.fn(async ({ data }: any) => {
                const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
                rows.push(row);
                return row;
              }),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            catalogProduct: {
              findMany: jest.fn(async ({ where }: any) =>
                (options.products ?? []).filter(
                  (product) =>
                    (where.tenantId === undefined || (product.tenantId ?? 'default') === where.tenantId) &&
                    where.id.in.includes(product.id) &&
                    (!where.isActive || product.isActive),
                ),
              ),
            },
          };
          h.prisma.connectionEnabled = true;
          h.prisma.$transaction = jest.fn((callback: (client: unknown) => Promise<unknown>) => callback(tx));
          h.prisma.salesOrder = tx.salesOrder;
          return tx;
        }

        it('numbers the order, its audit event and its handoff by the number the transaction assigned', async () => {
          const year = new Date().getFullYear();
          database({ latestOrderNo: `SO-${year}-0098` });

          const workspace = await create(sameRequest(), 'transaction-number');

          expect(workspace.order.orderNo).toBe(`SO-${year}-0099`);
          expect(h.audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ entityLabel: `SO-${year}-0099` }));
          expect(h.handoffs.createHandoff).toHaveBeenCalledWith(expect.objectContaining({ entityLabel: `SO-${year}-0099` }));
        });

        it('stores the source file digest of an imported customer PO on the order row', async () => {
          const tx = database();

          await service.createCustomerPoImportDraft(
            sameRequest({ sourceType: 'customer_purchase_order', sourceIssuedAt: '2026-09-22', sourceDocumentHash: 'a'.repeat(64) }),
            actor,
            'stored-digest',
          );

          expect(tx.salesOrder.create).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ sourceDocumentHash: 'a'.repeat(64) }) }),
          );
        });

        it('refuses a customer company outside the active tenant before persisting anything', async () => {
          const tx = database();

          await expect(create(sameRequest({ customerCompanyId: COMPANY_B }), 'foreign-company')).rejects.toThrow(
            'customerCompanyId must belong to this organization',
          );

          expect(tx.salesOrder.create).not.toHaveBeenCalled();
        });

        it('does not let a generic import of the same number block a customer PO', async () => {
          const genericImport = {
            order: { id: 'so-generic-import', orderNo: 'SO-2026-0090', origin: 'direct', companyId: COMPANY_A, sourceType: 'import', sourceReference: 'PO-96043195' },
          } as unknown as SalesOrderRecord;
          const tx = database({ existingOrder: genericImport });

          const created = await service.createCustomerPoImportDraft(
            sameRequest({ sourceType: 'customer_purchase_order', sourceIssuedAt: '2026-09-20', sourceDocumentHash: 'b'.repeat(64) }),
            actor,
            'customer-po-durable-lookup',
          );

          expect(created.order.id).not.toBe('so-generic-import');
          expect(tx.salesOrder.create).toHaveBeenCalledTimes(1);
        });

        describe('with catalog products', () => {
          const request = (productName?: string) =>
            sameRequest({ lines: [{ requestedText: 'Widget A', quantity: 5, uom: 'pcs', unitPrice: 100, productId: PRODUCT_ID, productName }] });

          it('refuses a product that is not active in this organization', async () => {
            const tx = database({ products: [{ id: PRODUCT_ID, defaultName: 'Old widget', isActive: false }] });

            await expect(create(request(), 'inactive-product')).rejects.toThrow(
              'Every productId must identify an active product in the current organization',
            );

            expect(tx.salesOrder.create).not.toHaveBeenCalled();
          });

          it('does not accept a product that belongs to another tenant\'s catalog', async () => {
            const tx = database({ products: [{ id: PRODUCT_ID, defaultName: 'Foreign widget', isActive: true, tenantId: 'other-tenant' }] });

            await expect(create(request(), 'foreign-product')).rejects.toThrow(
              'Every productId must identify an active product in the current organization',
            );

            expect(tx.salesOrder.create).not.toHaveBeenCalled();
          });

          it('writes the catalog\'s name on the line and on the commitment snapshot, not the typed one', async () => {
            const tx = database({ products: [{ id: PRODUCT_ID, defaultName: 'Canonical catalog name', isActive: true }] });

            const created = await create(request('Stale typed name'), 'active-product');

            expect(created.lines[0]?.productName).toBe('Canonical catalog name');
            expect(created.order.commitmentSnapshot?.lines[0]?.productName).toBe('Canonical catalog name');
            expect(tx.salesOrder.create).toHaveBeenCalledWith(
              expect.objectContaining({
                data: expect.objectContaining({
                  linesJson: [expect.objectContaining({ productName: 'Canonical catalog name' })],
                  commitmentSnapshotJson: expect.objectContaining({ lines: [expect.objectContaining({ productName: 'Canonical catalog name' })] }),
                }),
              }),
            );
          });

          it('replays an order whose product was deactivated since, without checking the catalog again', async () => {
            const first = await create(request(), 'before-deactivation');
            const [operation] = [...(service as any).directOrderOperations.values()] as Array<{ requestHash: string }>;
            h.prisma.connectionEnabled = false;
            const stored = (await service.getSalesOrderWorkspace(first.order.id)) as unknown as SalesOrderRecord;
            const stand = {
              products: [{ id: PRODUCT_ID, defaultName: 'Deactivated widget', isActive: false }],
              existingOrder: stored,
              persisted: [persistedRow(stored)],
            };

            const sameKeyTx = database({ ...stand, existingOperation: { requestHash: operation!.requestHash, salesOrderId: first.order.id } });
            const sameKeyReplay = await create(request(), 'before-deactivation');
            const freshKeyTx = database({ ...stand, existingOrderRequestHash: operation!.requestHash });
            const freshKeyReplay = await create(request(), 'after-deactivation');

            expect(sameKeyReplay.order.id).toBe(first.order.id);
            expect((sameKeyReplay as { replayed?: boolean }).replayed).toBe(true);
            expect(freshKeyReplay.order.id).toBe(first.order.id);
            expect((freshKeyReplay as { replayed?: boolean }).replayed).toBe(true);
            expect(sameKeyTx.catalogProduct.findMany).not.toHaveBeenCalled();
            expect(freshKeyTx.catalogProduct.findMany).not.toHaveBeenCalled();
          });
        });
      });
    });
  });

  describe('converting a quotation to an order', () => {
    it('creates a draft carrying the customer, the accepted commitment and the revision snapshot, and links it back', async () => {
      const ws = await service.createFromQuotation('qt-001', actor);

      expect(ws.order).toMatchObject({
        status: 'draft',
        linkedQuotationId: 'qt-001',
        customerCompanyName: 'TestCo',
        companyId: COMPANY_A,
        origin: 'quotation',
        sourceType: 'accepted_quotation',
        sourceReference: 'QT-001',
        sourceQuotationRevisionId: 'qt-001-r1',
        sourceQuotationRevisionNo: 1,
        commitmentSnapshot: expect.objectContaining({
          quotationId: 'qt-001',
          revisionId: 'qt-001-r1',
          revisionNo: 1,
          currencyCode: 'USD',
          totalAmount: 'USD 500.00',
        }),
      });
      expect(ws.lines).toHaveLength(1);
      expect(ws.lines[0]).toMatchObject({ requestedText: 'Widget A', quantity: 5, productId: PRODUCT_ID });
      expect(ws.timeline[0]?.label).toMatch(/sales order created/i);
      expect(h.quotations.applySalesOrderLinkToCache).toHaveBeenCalledWith('qt-001', expect.objectContaining({ status: 'draft' }), expect.any(String));
      expect(h.audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'sales_order.created_from_quotation' }));
    });

    it('refuses a quotation the customer has not accepted', async () => {
      h.quotations.source.quotation.documentLegalStatus = { documentStatusLegal: 'sent' };
      const before = (await service.listSalesOrders()).length;

      await expect(service.createFromQuotation('qt-001', actor)).rejects.toThrow(/accepted/i);

      expect(await service.listSalesOrders()).toHaveLength(before);
    });

    it('takes the acceptance from the customer portal together with the link on the quotation', async () => {
      h.quotations.source.quotation.documentLegalStatus = { documentStatusLegal: 'sent' };
      const acceptance = {
        revisionId: 'qt-001-r1',
        revisionNo: 1,
        revisionSnapshotHash: quotationRevisionSnapshotHash(h.quotations.source.currentRevision as never),
        acceptedAt: '2026-07-15T08:00:00.000Z',
        acceptedBy: 'buyer@example.test',
        acceptanceMethod: 'portal_click' as const,
      };

      const ws = await service.createFromQuotation('qt-001', actor, acceptance);

      expect(ws.order.approvalContext).toMatchObject({ acceptedBy: 'buyer@example.test', acceptanceMethod: 'portal_click' });
      expect(h.quotations.applySalesOrderLinkToCache).toHaveBeenCalledWith('qt-001', expect.objectContaining({ status: 'draft' }), expect.any(String), acceptance);
    });

    it.each([
      ['an instant later on the same calendar day', '2026-07-14T23:30:00+03:00', true],
      ['an instant already past on the same calendar day', '2026-07-14T22:59:59+03:00', false],
    ])('judges validity by the exact time: %s', async (_name, validUntil, accepted) => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-14T20:00:00.000Z'));
      try {
        h.quotations.source.quotation.validUntil = validUntil;
        h.quotations.source.currentRevision.validUntil = validUntil;

        const conversion = service.createFromQuotation('qt-001', actor);

        if (accepted) await expect(conversion).resolves.toMatchObject({ order: { status: 'draft' } });
        else await expect(conversion).rejects.toThrow(`Quotation QT-001 expired on ${validUntil}`);
      } finally {
        jest.useRealTimers();
      }
    });

    it('returns the order that already links to the quotation instead of making a second', async () => {
      const first = await service.createFromQuotation('qt-001', actor);

      const again = await service.createFromQuotation('qt-001', actor);

      expect(again.order.id).toBe(first.order.id);
      expect(h.quotations.applySalesOrderLinkToCache).toHaveBeenCalledTimes(1);
    });

    it('converts again after the earlier order was cancelled', async () => {
      const first = await service.createFromQuotation('qt-001', actor);
      await service.cancelOrder(first.order.id, actor);

      const second = await service.createFromQuotation('qt-001', actor);

      expect(second.order.id).not.toBe(first.order.id);
      expect(second.order.status).toBe('draft');
    });

    /** The connected path: a stand-in transaction that stores what is created and answers reads from it. */
    function convertingDatabase() {
      // Rows written inside the transaction become visible to other readers only when it commits;
      // a thrown error discards them, as the database would.
      let committed: any[] = [];
      let pending: any[] = [];
      const table = (rows: () => any[]) => ({
        findMany: jest.fn(async (args: any) => (args.select ? rows().map((row) => ({ orderNo: row.orderNo })) : rows().map((row) => structuredClone(row)))),
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => {
          rows().push({ ...data, createdAt: new Date(), updatedAt: new Date() });
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      });
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'qt-001' }]),
        salesOrder: table(() => pending),
      };
      h.prisma.connectionEnabled = true;
      h.prisma.$executeRaw = tx.$executeRaw;
      h.prisma.$queryRaw = tx.$queryRaw;
      h.prisma.salesOrder = table(() => committed);
      h.prisma.$transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) => {
        pending = structuredClone(committed);
        const result = await callback(tx);
        committed = pending;
        return result;
      });
      return tx;
    }

    it('collapses two concurrent conversions of one quotation into one order and one link', async () => {
      const tx = convertingDatabase();

      const [a, b] = await Promise.all([service.createFromQuotation('qt-001', actor), service.createFromQuotation('qt-001', actor)]);

      expect(a.order.id).toBe(b.order.id);
      expect(tx.salesOrder.create).toHaveBeenCalledTimes(1);
      expect(h.quotations.persistSalesOrderLinkTx).toHaveBeenCalledTimes(1);
    });

    it('leaves no order behind when writing the link on the quotation fails', async () => {
      convertingDatabase();
      h.quotations.persistSalesOrderLinkTx.mockRejectedValueOnce(new Error('quotation link write failed'));

      await expect(service.createFromQuotation('qt-001', actor)).rejects.toThrow('quotation link write failed');

      expect(await service.listSalesOrders()).toEqual([]);
      expect(h.quotations.applySalesOrderLinkToCache).not.toHaveBeenCalled();
      expect(h.quotations.publishCommittedQuotation).not.toHaveBeenCalled();
      expect(h.audit.recordEvent).not.toHaveBeenCalled();
    });
  });

  describe('confirming an order', () => {
    it('confirms a draft, locks its prices, records it on the timeline and the audit trail, and refreshes margins', async () => {
      const created = await draft();

      const ws = await service.confirmOrder(created.order.id, actor);

      expect(ws.order.status).toBe('confirmed');
      expect(ws.order.lockedPricesJson).toEqual([expect.objectContaining({ unitPrice: 'USD 100.00' })]);
      expect(ws.order.pricesLockedAt).not.toBeNull();
      expect(ws.timeline[0]?.label).toMatch(/confirmed/i);
      expect(h.audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'sales_order.confirmed', entityId: created.order.id }));
      expect(h.landedCost.refreshOrderMargins).toHaveBeenCalledWith(created.order.orderNo);
    });

    it.each(['confirm again', 'cancel then confirm'])('refuses to %s, and leaves the locked prices and status alone', async (path) => {
      const ws = await confirmed();
      if (path === 'cancel then confirm') await service.cancelOrder(ws.order.id, actor);
      const before = await service.getSalesOrderWorkspace(ws.order.id);

      await expect(service.confirmOrder(ws.order.id, actor)).rejects.toBeInstanceOf(BadRequestException);

      const after = await service.getSalesOrderWorkspace(ws.order.id);
      expect(after.order.lockedPricesJson).toEqual(before.order.lockedPricesJson);
      expect(after.order.status).toBe(before.order.status);
    });

    it('refuses an unknown order', async () => {
      await expect(service.confirmOrder('ghost-id', actor)).rejects.toBeInstanceOf(NotFoundException);
    });

    /**
     * The connected path. A stand-in for the transaction answers what the confirmation reads
     * and records what it writes; the atomic commit, the lock and the one-time projection under
     * concurrency are run on PostgreSQL in sales-order-confirmation.pg.spec.ts.
     */
    describe('with the database connected', () => {
      const ORDER_ID = '33333333-3333-4333-8333-333333333333';
      const LINE_ID = '44444444-4444-4444-8444-444444444444';
      const draftRow = () => ({
        id: ORDER_ID,
        tenantId: 'default',
        orderNo: 'SO-2026-0042',
        status: 'draft',
        companyId: COMPANY_A,
        customerCompanyName: 'TestCo',
        responsibleUserId: OWNER_ID,
        responsibleUserName: 'agent',
        responsibleUser: 'agent',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'PO-42',
        sourceIssuedAt: null,
        currencyCode: 'USD',
        totalAmount: 'USD 500.00',
        promisedDate: '2026-12-31',
        linkedQuotationNo: '',
        linkedQuotationId: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        balanceSummary: 'No payment yet.',
        nextAction: 'Confirm order.',
        pricesLockedAt: null,
        lockedPricesJson: null,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        approvalContextJson: { decision: 'not_required', reason: 'Standard terms' },
        commitmentSnapshotJson: null,
        linesJson: [{ id: LINE_ID, requestedText: 'Widget A', productName: 'Widget', quantity: 10, uom: 'pcs', unitPrice: 'USD 50.00', lineTotal: 'USD 500.00', reservedQty: 0, procuredQty: 0, shippedQty: 0, deliveredQty: 0, openQty: 10, backOrderQty: 0 }],
        fulfillmentJson: { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 10 },
        linkedQuotationJson: null,
        linkedShipmentsJson: [],
        timelineJson: [],
      });

      function confirmingTx(options: { alreadyConfirmed?: boolean; failReceivable?: boolean } = {}) {
        // The transaction works on its own copy of the row; it reaches other readers only on commit.
        const committed: Record<string, any> = draftRow();
        let pending: Record<string, any> = structuredClone(committed);
        const row = committed;
        if (options.alreadyConfirmed) {
          Object.assign(row, { status: 'confirmed', pricesLockedAt: new Date('2026-07-14T10:00:00.000Z'), lockedPricesJson: row.linesJson, timelineJson: [{ at: '2026-07-14T10:00:00.000Z', label: 'Sales order confirmed', actor: 'Admin User' }] });
        }
        const existing = (id: string) => (options.alreadyConfirmed ? { id } : null);
        const tableOf = (store: () => Record<string, any>) => ({
          findFirst: jest.fn(async () => structuredClone(store())),
          findUnique: jest.fn(async () => structuredClone(store())),
          findMany: jest.fn(async () => [structuredClone(store())]),
          updateMany: jest.fn(async ({ data }: any) => {
            Object.assign(store(), data, { updatedAt: new Date(store().updatedAt.getTime() + 1) });
            return { count: 1 };
          }),
        });
        const tx: Record<string, any> = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          $queryRaw: jest.fn().mockResolvedValue([]),
          authUser: { findFirst: jest.fn().mockResolvedValue({ id: OWNER_ID, displayName: 'Sales Owner', rolesJson: ['sales_manager'] }) },
          salesOrder: tableOf(() => pending),
          procDemandGroup: { findUnique: jest.fn(async () => existing('demand-1')), create: jest.fn().mockResolvedValue({ id: 'demand-1' }) },
          finBalanceEntry: {
            findUnique: jest.fn(async () => existing('receivable-1')),
            create: options.failReceivable ? jest.fn().mockRejectedValue(new Error('receivable write failed')) : jest.fn().mockResolvedValue({ id: 'receivable-1' }),
          },
          finBalanceEvent: { create: jest.fn().mockResolvedValue({ id: 'balance-event-1' }) },
          task: {
            findFirst: jest.fn().mockResolvedValueOnce(existing('task-1')).mockResolvedValueOnce({ taskSeq: 8 }),
            create: jest.fn().mockResolvedValue({ id: 'task-1', taskNo: 'TASK-009' }),
          },
          taskEvent: { create: jest.fn().mockResolvedValue(undefined) },
        };
        h.prisma.connectionEnabled = true;
        h.prisma.$executeRaw = tx.$executeRaw;
        h.prisma.$queryRaw = tx.$queryRaw;
        h.prisma.salesOrder = tableOf(() => committed);
        h.prisma.$transaction = jest.fn(async (callback: (client: unknown) => Promise<unknown>) => {
          pending = structuredClone(committed);
          const result = await callback(tx);
          Object.assign(committed, pending);
          return result;
        });
        return tx;
      }

      it('creates the demand, the receivable, the task and the audit event in one transaction', async () => {
        const tx = confirmingTx();

        const result = await service.confirmOrder(ORDER_ID, actor);

        expect(result.order.status).toBe('confirmed');
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(tx.procDemandGroup.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ tenantId: 'default', sourceSalesOrderId: ORDER_ID }) }),
        );
        expect(tx.finBalanceEntry.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ tenantId: 'default', sourceSalesOrderId: ORDER_ID, kind: 'receivable', companyId: COMPANY_A }) }),
        );
        expect(tx.task.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ tenantId: 'default', sourceType: 'sales_order', sourceId: ORDER_ID, salesOrderId: ORDER_ID, assigneeId: OWNER_ID }) }),
        );
        expect(h.audit.recordEventDurably).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'sales_order.confirmed' }),
          expect.any(String),
          tx,
        );
        expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
      });

      it('leaves the draft and its empty timeline, and fires no side effect, when the commitment projection fails', async () => {
        confirmingTx({ failReceivable: true });

        await expect(service.confirmOrder(ORDER_ID, actor)).rejects.toThrow('receivable write failed');

        const after = await service.getSalesOrderWorkspace(ORDER_ID);
        expect(after.order.status).toBe('draft');
        expect(after.order.pricesLockedAt).toBeNull();
        expect(after.timeline).toEqual([]);
        expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
        expect(h.audit.rememberEvent).not.toHaveBeenCalled();
        expect(h.landedCost.refreshOrderMargins).not.toHaveBeenCalled();
      });

      it('answers an already-complete confirmation without projecting it a second time', async () => {
        const tx = confirmingTx({ alreadyConfirmed: true });

        const result = await service.confirmOrder(ORDER_ID, actor);

        expect(result.order.status).toBe('confirmed');
        expect(result.timeline).toEqual([{ at: '2026-07-14T10:00:00.000Z', label: 'Sales order confirmed', actor: 'Admin User' }]);
        expect(tx.procDemandGroup.create).not.toHaveBeenCalled();
        expect(tx.finBalanceEntry.create).not.toHaveBeenCalled();
        expect(tx.task.create).not.toHaveBeenCalled();
        expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
      });

      it('refuses a confirmed order whose commitment projection is incomplete', async () => {
        const tx = confirmingTx({ alreadyConfirmed: true });
        tx.finBalanceEntry.findUnique.mockResolvedValue(null);

        await expect(service.confirmOrder(ORDER_ID, actor)).rejects.toThrow('incomplete commitment projection');
      });
    });
  });

  describe('changing the promised date', () => {
    it('updates the date and records the change', async () => {
      const created = await draft();

      const ws = await service.updatePromisedDate(created.order.id, { promisedDate: '2026-06-30' }, actor);

      expect(ws.order.promisedDate).toBe('2026-06-30');
      expect(ws.timeline[0]?.label).toBe('Promised date updated to 2026-06-30');
    });

    it('refuses a date that is not YYYY-MM-DD', async () => {
      const created = await draft({ promisedDate: '2026-10-01' });

      await expect(service.updatePromisedDate(created.order.id, { promisedDate: '30/06/2026' }, actor)).rejects.toBeInstanceOf(BadRequestException);

      expect((await service.getSalesOrderWorkspace(created.order.id)).order.promisedDate).toBe('2026-10-01');
    });
  });

  describe('posting a delivery', () => {
    const shipment = { id: 'shp-1', shipmentNo: 'SHP-001', status: 'delivered', etaDate: null, trackingRef: '' };

    it.each([
      [2, 'partially_fulfilled'],
      [5, 'fulfilled'],
    ])('after %s of 5 units are delivered the order is %s', async (delivered, status) => {
      const ws = await confirmed();

      const result = await service.registerShipmentDelivery(ws.order.id, delivered, ws.lines[0]!.id, shipment, actor);

      expect(result.order.status).toBe(status);
      expect(result.lines[0]?.deliveredQty).toBe(delivered);
    });
  });

  describe('changing a price after confirmation', () => {
    const repriced = (ws: { lines: unknown[] }, unitPrice: string) =>
      ws.lines.map((line) => ({ ...(line as object), unitPrice })) as never[];

    it('refuses to start before the order is confirmed and locked', async () => {
      const created = await draft();

      await expect(service.requestPriceChange(created.order.id, 'user-1', [])).rejects.toMatchObject({
        message: 'Order is not in confirmed+locked state.',
      });
    });

    it('refuses a request that changes no price', async () => {
      const ws = await confirmed();

      await expect(service.requestPriceChange(ws.order.id, 'user-1', repriced(ws, 'USD 100.00'))).rejects.toBeInstanceOf(BadRequestException);
    });

    it('answers a price change on a confirmed order with a request for approval, recorded and alerted', async () => {
      const ws = await confirmed();

      await expect(service.requestPriceChange(ws.order.id, 'user-1', repriced(ws, 'USD 120.00'))).rejects.toBeInstanceOf(ForbiddenException);

      expect((await service.getSalesOrderWorkspace(ws.order.id)).order.priceUnlockRequestedBy).toBe('user-1');
      expect(h.alerts.createAlert).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'price_change_request', entityId: ws.order.id }),
      );
    });

    it('applies the approved prices, locks them anew, clears the request and resolves the alert', async () => {
      const ws = await confirmed();
      await expect(service.requestPriceChange(ws.order.id, 'user-1', repriced(ws, 'USD 120.00'))).rejects.toBeInstanceOf(ForbiddenException);

      const approved = await service.approvePriceChange(ws.order.id, 'approver', repriced(ws, 'USD 120.00'));

      expect(approved.order).toMatchObject({ priceUnlockApprovedBy: 'approver', priceUnlockRequestedBy: null });
      expect(approved.lines[0]?.unitPrice).toBe('USD 120.00');
      expect(approved.order.lockedPricesJson).toEqual([expect.objectContaining({ unitPrice: 'USD 120.00' })]);
      expect(h.alerts.resolveByEntity).toHaveBeenCalledWith('sales_order', ws.order.id, 'price_change_request');
    });
  });
});
