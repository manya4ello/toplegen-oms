/**
 * ReturnsService - behaviour pinned for mutation testing (test audit).
 *
 * Complements returns-validation.spec.ts (BUG-156 basics) and
 * returns.status-transitions.spec.ts (lifecycle matrix). Here: quantity limits,
 * money, what is written to the DB, credit note, audit/alert, list/search,
 * numbering and the DB -> memory mapping.
 */

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ReturnsService } from './returns.service';
import { isKnownNoEffectFailure } from '../common/idempotency-retention';
import type { AuthUser } from '../auth/auth.types';
import type { CreateReturnRequest, ReturnStatus } from './returns.types';

const actor = {
  id: 'user-1',
  login: 'ivan',
  displayName: 'Ivan I.',
  tenantId: 'tenant-a',
} as unknown as AuthUser;

type OrderLine = {
  productName?: string | null;
  requestedText?: string | null;
  deliveredQty: number;
  unitPrice: string | null;
};

function orderOf(lines: OrderLine[], orderOverrides: Record<string, unknown> = {}) {
  return {
    order: { orderNo: 'SO-1', currencyCode: 'USD', ...orderOverrides },
    lines,
  };
}

const drill = (deliveredQty: number, unitPrice: string | null = 'USD 10.00'): OrderLine => ({
  productName: 'Drill X200',
  requestedText: 'Drill X200',
  deliveredQty,
  unitPrice,
});

// ---- fake Prisma (in-memory table, honours tenantId / orderBy) ---------------

type Row = Record<string, any>;

function fakePrisma(initial: Row[] = []) {
  const table: Row[] = [...initial];
  const returnRequest = {
    findMany: jest.fn(async (args: any) => {
      const rows = table.filter((r) => r.tenantId === args.where.tenantId);
      if (args.orderBy?.createdAt === 'desc') {
        rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return rows;
    }),
    findFirst: jest.fn(async (args: any) => {
      const hit = table.find(
        (r) => r.id === args.where.id && r.tenantId === args.where.tenantId,
      );
      return hit ? { id: hit.id } : null;
    }),
    updateMany: jest.fn(async (args: any) => {
      const hits = table.filter(
        (r) => r.id === args.where.id && r.tenantId === args.where.tenantId,
      );
      hits.forEach((h) => Object.assign(h, args.data));
      return { count: hits.length };
    }),
    create: jest.fn(async (args: any) => {
      table.push({ createdAt: new Date(), ...args.data });
      return args.data;
    }),
  };
  return {
    table,
    returnRequest,
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
  };
}

function memoryPrisma() {
  return {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
  };
}

function dbRow(over: Row = {}): Row {
  return {
    id: 'ret-1',
    tenantId: 'tenant-a',
    returnNo: 'RMA-2026-0001',
    status: 'requested',
    customerCompanyName: 'Acme',
    responsibleUser: 'Ivan I.',
    linkedOrderNo: 'SO-1',
    linkedOrderId: 'order-1',
    totalAmount: 'USD 20.00',
    currencyCode: 'USD',
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    linesJson: [
      { id: 'ret-1-line-1', productName: 'Drill X200', quantity: 2, uom: 'pcs', unitPrice: 'USD 10.00', reason: 'defect', notes: null },
    ],
    creditNoteJson: { issued: false, amount: null, issuedAt: null },
    timelineJson: [{ at: '2026-01-01T10:00:00.000Z', label: 'Return request created', actor: 'Ivan I.' }],
    ...over,
  };
}

// ---- service factory ---------------------------------------------------------

let tenant = 'tenant-a';
let audit: { recordEvent: jest.Mock };
let alerts: { createAlert: jest.Mock };

function build(opts: {
  prisma?: any;
  orders?: Record<string, ReturnType<typeof orderOf>>;
  order?: ReturnType<typeof orderOf>;
  ledger?: any;
} = {}) {
  const getSalesOrderWorkspace = jest.fn(async (id: string) => {
    if (opts.orders) {
      const hit = opts.orders[id];
      if (!hit) throw new Error('not found');
      return hit;
    }
    return opts.order ?? orderOf([drill(10)]);
  });
  const prisma = opts.prisma ?? memoryPrisma();
  const service = new ReturnsService(
    prisma,
    audit as any,
    alerts as any,
    { getTenantId: () => tenant } as any,
    { getSalesOrderWorkspace } as any,
    opts.ledger,
  );
  return { service, prisma, getSalesOrderWorkspace };
}

function input(
  quantity = 1,
  over: Partial<CreateReturnRequest> = {},
): CreateReturnRequest {
  return {
    linkedOrderId: 'order-1',
    linkedOrderNo: 'SO-1',
    customerCompanyName: 'Acme',
    responsibleUser: 'Ivan I.',
    lines: [{ productName: 'Drill X200', quantity, uom: 'pcs', reason: 'defect' }],
    ...over,
  };
}

async function rejection(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected the call to be rejected');
}

async function walk(service: ReturnsService, id: string, ...path: ReturnStatus[]) {
  let last: any;
  for (const s of path) last = await service.updateReturnStatus(id, s, actor);
  return last;
}

beforeEach(() => {
  tenant = 'tenant-a';
  audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  alerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
});

// =============================================================================
describe('createReturn - request validation', () => {
  it('refuses a blank linked order id without even looking the order up', async () => {
    const { service, getSalesOrderWorkspace } = build();
    const err = await rejection(service.createReturn(input(1, { linkedOrderId: '   ' }), actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
    expect(getSalesOrderWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a missing linked order id', async () => {
    const { service } = build();
    const err = await rejection(service.createReturn(input(1, { linkedOrderId: undefined as any }), actor));
    expect(err).toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['an empty list', []],
    ['no list at all', undefined],
  ])('refuses %s of lines with a no-effect BadRequest', async (_name, lines) => {
    const { service, getSalesOrderWorkspace } = build();
    const err = await rejection(service.createReturn(input(1, { lines: lines as any }), actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
    expect(getSalesOrderWorkspace).not.toHaveBeenCalled();
  });

  it('looks the order up by the trimmed id and stores the trimmed id', async () => {
    const { service, getSalesOrderWorkspace } = build();
    const ws = await service.createReturn(input(1, { linkedOrderId: '  order-1  ' }), actor);
    expect(getSalesOrderWorkspace).toHaveBeenCalledWith('order-1');
    expect(ws.returnRequest.linkedOrderId).toBe('order-1');
  });

  it('a missing order is a no-effect BadRequest (so the idempotency key can be reused)', async () => {
    const { service } = build({ orders: {} });
    const err = await rejection(service.createReturn(input(1), actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
  });

  it('refuses a return against a historical (immutable) order', async () => {
    const { service } = build({
      order: orderOf([drill(10)], { origin: 'external_history', status: 'historical_executed' }),
    });
    await expect(service.createReturn(input(1), actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('blank product name is refused and names the offending line number', async () => {
    const { service } = build();
    const err = await rejection(
      service.createReturn(
        input(1, {
          lines: [
            { productName: 'Drill X200', quantity: 1, uom: 'pcs', reason: 'defect' },
            { productName: '   ', quantity: 1, uom: 'pcs', reason: 'defect' },
          ],
        }),
        actor,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
    expect(String(err.message)).toContain('Line 2');
  });

  it('missing product name is a BadRequest, not a crash', async () => {
    const { service } = build();
    const err = await rejection(
      service.createReturn(
        input(1, { lines: [{ quantity: 1, uom: 'pcs', reason: 'defect' } as any] }),
        actor,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['missing', undefined],
  ])('a %s quantity is refused (negative quantity must never become a credit)', async (_n, q) => {
    const { service } = build();
    const err = await rejection(
      service.createReturn(
        input(1, { lines: [{ productName: 'Drill X200', quantity: q as any, uom: 'pcs', reason: 'defect' }] }),
        actor,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
  });

  it('quantity error names the offending line number', async () => {
    const { service } = build();
    const err = await rejection(
      service.createReturn(
        input(1, {
          lines: [
            { productName: 'Drill X200', quantity: 1, uom: 'pcs', reason: 'defect' },
            { productName: 'Drill X200', quantity: 0, uom: 'pcs', reason: 'defect' },
          ],
        }),
        actor,
      ),
    );
    expect(String(err.message)).toContain('Line 2');
  });

  it('refused returns leave nothing behind: no audit, no alert, no DB write, empty list', async () => {
    const prisma = fakePrisma();
    const { service } = build({ prisma });
    await rejection(service.createReturn(input(99), actor));
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(alerts.createAlert).not.toHaveBeenCalled();
    expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    expect(await service.listReturns()).toEqual([]);
  });
});

// =============================================================================
describe('createReturn - quantity limits against what was delivered', () => {
  it('allows returning exactly what was delivered, refuses one more', async () => {
    const { service } = build({ order: orderOf([drill(5)]) });
    const ok = await service.createReturn(input(5), actor);
    expect(ok.lines[0]!.quantity).toBe(5);
    const { service: s2 } = build({ order: orderOf([drill(5)]) });
    const err = await rejection(s2.createReturn(input(6), actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
  });

  it('a product that is not on the order at all cannot be returned', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const err = await rejection(
      service.createReturn(
        input(1, { lines: [{ productName: 'Tap M8', quantity: 1, uom: 'pcs', reason: 'defect' }] }),
        actor,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(isKnownNoEffectFailure(err)).toBe(true);
  });

  it('a product ordered but with zero delivered cannot be returned', async () => {
    const { service } = build({ order: orderOf([drill(0)]) });
    await expect(service.createReturn(input(1), actor)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('matches the product ignoring case and surrounding spaces', async () => {
    const { service } = build({
      order: orderOf([{ productName: '  DRILL x200 ', deliveredQty: 4, unitPrice: 'USD 10.00' }]),
    });
    const ws = await service.createReturn(
      input(4, { lines: [{ productName: ' drill X200', quantity: 4, uom: 'pcs', reason: 'defect' }] }),
      actor,
    );
    expect(ws.lines[0]!.productName).toBe('drill X200');
    expect(ws.returnRequest.totalAmount).toBe('USD 40.00');
  });

  it('falls back to the requested text when the order line has no product name', async () => {
    const { service } = build({
      order: orderOf([{ productName: null, requestedText: 'Drill X200', deliveredQty: 3, unitPrice: 'USD 10.00' }]),
    });
    const ws = await service.createReturn(input(3), actor);
    expect(ws.returnRequest.totalAmount).toBe('USD 30.00');
    await expect(service.createReturn(input(1), actor)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uses the product name even when the requested text is missing', async () => {
    const { service } = build({
      order: orderOf([{ productName: 'Drill X200', requestedText: undefined, deliveredQty: 3, unitPrice: 'USD 10.00' }]),
    });
    const ws = await service.createReturn(input(3), actor);
    expect(ws.lines[0]!.quantity).toBe(3);
  });

  it('order lines with no name at all are ignored, not matched to blank returns', async () => {
    const { service } = build({
      order: orderOf([
        { productName: null, requestedText: null, deliveredQty: 50, unitPrice: 'USD 1.00' },
        drill(2),
      ]),
    });
    await expect(
      service.createReturn(
        input(1, { lines: [{ productName: 'Drill X200', quantity: 3, uom: 'pcs', reason: 'defect' }] }),
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('delivered quantities of the same product on several order lines add up', async () => {
    const { service } = build({ order: orderOf([drill(5), drill(5)]) });
    const ok = await service.createReturn(input(10), actor);
    expect(ok.lines[0]!.quantity).toBe(10);
    await expect(service.createReturn(input(1), actor)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the first order line price wins when the same product has several prices', async () => {
    const { service } = build({
      order: orderOf([drill(5, 'USD 10.00'), drill(5, 'USD 99.00')]),
    });
    const ws = await service.createReturn(input(2), actor);
    expect(ws.lines[0]!.unitPrice).toBe('USD 10.00');
    expect(ws.returnRequest.totalAmount).toBe('USD 20.00');
  });

  it('two lines for the same product in one request share the remaining headroom', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const two = (a: number, b: number) =>
      input(1, {
        lines: [
          { productName: 'Drill X200', quantity: a, uom: 'pcs', reason: 'defect' },
          { productName: 'drill x200 ', quantity: b, uom: 'pcs', reason: 'defect' },
        ],
      });
    const err = await rejection(service.createReturn(two(6, 6), actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(String(err.message)).toContain('Line 2');
    const ok = await service.createReturn(two(6, 4), actor);
    expect(ok.lines.map((l) => l.quantity)).toEqual([6, 4]);
    expect(ok.returnRequest.linesCount).toBe(2);
  });

  it('different products do not eat each other\'s headroom', async () => {
    const { service } = build({
      order: orderOf([drill(5), { productName: 'Tap M8', deliveredQty: 5, unitPrice: 'USD 2.00' }]),
    });
    const ws = await service.createReturn(
      input(1, {
        lines: [
          { productName: 'Drill X200', quantity: 5, uom: 'pcs', reason: 'defect' },
          { productName: 'Tap M8', quantity: 5, uom: 'pcs', reason: 'defect' },
        ],
      }),
      actor,
    );
    expect(ws.returnRequest.totalAmount).toBe('USD 60.00');
  });
});

// =============================================================================
describe('createReturn - earlier returns of the same order', () => {
  it('returns of ANOTHER order do not use up this order\'s quantity', async () => {
    const { service } = build({
      orders: { 'order-1': orderOf([drill(10)]), 'order-2': orderOf([drill(10)]) },
    });
    await service.createReturn(input(8), actor);
    const ok = await service.createReturn(input(8, { linkedOrderId: 'order-2' }), actor);
    expect(ok.returnRequest.linkedOrderId).toBe('order-2');
  });

  it('padded and trimmed order ids refer to the same order', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    await service.createReturn(input(8, { linkedOrderId: ' order-1 ' }), actor);
    await expect(service.createReturn(input(5, { linkedOrderId: 'order-1' }), actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('a rejected return frees its quantity again', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const first = await service.createReturn(input(8), actor);
    await service.updateReturnStatus(first.returnRequest.id, 'rejected', actor);
    const again = await service.createReturn(input(8), actor);
    expect(again.lines[0]!.quantity).toBe(8);
  });

  it.each<[string, ReturnStatus[]]>([
    ['requested', []],
    ['approved', ['approved']],
    ['in transit', ['approved', 'in_transit']],
    ['received', ['approved', 'in_transit', 'received']],
    ['credited', ['approved', 'in_transit', 'received', 'credited']],
  ])('a %s return still counts as returned', async (_n, path) => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const first = await service.createReturn(input(8), actor);
    await walk(service, first.returnRequest.id, ...path);
    await expect(service.createReturn(input(3), actor)).rejects.toBeInstanceOf(BadRequestException);
    const ok = await service.createReturn(input(2), actor);
    expect(ok.lines[0]!.quantity).toBe(2);
  });

  it('earlier quantities are matched ignoring case and padding of the stored product name', async () => {
    const prisma = fakePrisma([
      dbRow({
        linesJson: [{ id: 'x', productName: '  DRILL x200 ', quantity: 8, uom: 'pcs', unitPrice: 'USD 10.00', reason: 'defect', notes: null }],
      }),
    ]);
    const { service } = build({ prisma });
    await expect(service.createReturn(input(3), actor)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createReturn(input(2), actor)).resolves.toBeTruthy();
  });
});

// =============================================================================
describe('createReturn - money', () => {
  it('uses the order currency, trimmed and upper-cased, ignoring the client currency', async () => {
    const { service } = build({ order: orderOf([drill(5)], { currencyCode: ' eur ' }) });
    const ws = await service.createReturn(input(2, { currencyCode: 'usd' }), actor);
    expect(ws.returnRequest.currencyCode).toBe('EUR');
    expect(ws.returnRequest.totalAmount).toBe('EUR 20.00');
  });

  it.each([null, '', '   '])(
    'falls back to the client currency (normalised) when the order has none (%p)',
    async (orderCur) => {
      const { service } = build({ order: orderOf([drill(5)], { currencyCode: orderCur }) });
      const ws = await service.createReturn(input(2, { currencyCode: ' gbp ' }), actor);
      expect(ws.returnRequest.currencyCode).toBe('GBP');
      expect(ws.returnRequest.totalAmount).toBe('GBP 20.00');
    },
  );

  it('defaults to ILS when neither order nor client give a currency', async () => {
    const { service } = build({ order: orderOf([drill(5)], { currencyCode: undefined }) });
    const ws = await service.createReturn(input(2), actor);
    expect(ws.returnRequest.currencyCode).toBe('ILS');
    expect(ws.returnRequest.totalAmount).toBe('ILS 20.00');
  });

  it('sums price x quantity over all lines, reading grouped numbers', async () => {
    const { service } = build({
      order: orderOf([
        drill(5, 'USD 1,234.50'),
        { productName: 'Tap M8', deliveredQty: 5, unitPrice: 'USD 0.33' },
      ]),
    });
    const ws = await service.createReturn(
      input(1, {
        lines: [
          { productName: 'Drill X200', quantity: 2, uom: 'pcs', reason: 'defect' },
          { productName: 'Tap M8', quantity: 3, uom: 'pcs', reason: 'defect' },
        ],
      }),
      actor,
    );
    // 2 * 1234.50 + 3 * 0.33 = 2469.99
    expect(ws.returnRequest.totalAmount).toBe('USD 2469.99');
  });

  it('the order price beats the client price; the client price is used only when the order has none', async () => {
    const withOrderPrice = build({ order: orderOf([drill(5, 'USD 10.00')]) });
    const a = await withOrderPrice.service.createReturn(
      input(1, { lines: [{ productName: 'Drill X200', quantity: 1, uom: 'pcs', unitPrice: 'USD 500.00', reason: 'defect' }] }),
      actor,
    );
    expect(a.lines[0]!.unitPrice).toBe('USD 10.00');

    const noOrderPrice = build({ order: orderOf([drill(5, null)]) });
    const b = await noOrderPrice.service.createReturn(
      input(1, { lines: [{ productName: 'Drill X200', quantity: 2, uom: 'pcs', unitPrice: 'USD 7.00', reason: 'defect' }] }),
      actor,
    );
    expect(b.lines[0]!.unitPrice).toBe('USD 7.00');
    expect(b.returnRequest.totalAmount).toBe('USD 14.00');
  });

  it('no price anywhere means no total (null), and the line price is null', async () => {
    const { service } = build({ order: orderOf([drill(5, null)]) });
    const ws = await service.createReturn(input(2), actor);
    expect(ws.lines[0]!.unitPrice).toBeNull();
    expect(ws.returnRequest.totalAmount).toBeNull();
  });

  it('a zero total is "no total", not "USD 0.00"', async () => {
    const { service } = build({ order: orderOf([drill(5, 'USD 0.00')]) });
    const ws = await service.createReturn(input(2), actor);
    expect(ws.returnRequest.totalAmount).toBeNull();
  });

  it('a line without price does not break the total of the others', async () => {
    const { service } = build({
      order: orderOf([drill(5, 'USD 10.00'), { productName: 'Tap M8', deliveredQty: 5, unitPrice: null }]),
    });
    const ws = await service.createReturn(
      input(1, {
        lines: [
          { productName: 'Drill X200', quantity: 2, uom: 'pcs', reason: 'defect' },
          { productName: 'Tap M8', quantity: 2, uom: 'pcs', reason: 'defect' },
        ],
      }),
      actor,
    );
    expect(ws.returnRequest.totalAmount).toBe('USD 20.00');
  });
});

// =============================================================================
describe('createReturn - what is stored', () => {
  it('builds the request header from trimmed input and starts as "requested"', async () => {
    const { service } = build();
    const ws = await service.createReturn(
      input(2, {
        customerCompanyName: '  Acme Ltd ',
        responsibleUser: ' Petr ',
        linkedOrderNo: '  SO-1 ',
        linkedOrderId: ' order-1 ',
      }),
      actor,
    );
    expect(ws.returnRequest).toMatchObject({
      status: 'requested',
      customerCompanyName: 'Acme Ltd',
      responsibleUser: 'Petr',
      linkedOrderNo: 'SO-1',
      linkedOrderId: 'order-1',
      linesCount: 1,
      totalAmount: 'USD 20.00',
      currencyCode: 'USD',
    });
    expect(ws.returnRequest.id).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(ws.returnRequest.createdAt))).toBe(false);
  });

  it.each([undefined, '', '   '])('responsible user falls back to the actor name (%p)', async (ru) => {
    const { service } = build();
    const ws = await service.createReturn(input(1, { responsibleUser: ru }), actor);
    expect(ws.returnRequest.responsibleUser).toBe('Ivan I.');
  });

  it('starts with no credit note and one timeline entry written by the actor', async () => {
    const { service } = build();
    const ws = await service.createReturn(input(1), actor);
    expect(ws.creditNote).toStrictEqual({ issued: false, amount: null, issuedAt: null });
    expect(ws.timeline).toHaveLength(1);
    expect(ws.timeline[0]).toMatchObject({ actor: 'Ivan I.', at: ws.returnRequest.createdAt });
    expect(ws.timeline[0]!.label).toEqual(expect.any(String));
    expect(ws.timeline[0]!.label.length).toBeGreaterThan(0);
  });

  it('line rows: numbered ids, trimmed name, defaults for uom / reason / notes', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const ws = await service.createReturn(
      input(1, {
        lines: [
          { productName: ' Drill X200 ', quantity: 1, uom: '', reason: '' as any, notes: '   ' },
          { productName: 'Drill X200', quantity: 2, uom: 'box', reason: 'wrong_item', notes: '  scratched ' },
          { productName: 'Drill X200', quantity: 3, uom: undefined as any, reason: undefined as any },
        ],
      }),
      actor,
    );
    const id = ws.returnRequest.id;
    expect(ws.lines.map((l) => l.id)).toEqual([`${id}-line-1`, `${id}-line-2`, `${id}-line-3`]);
    expect(ws.lines[0]).toMatchObject({ productName: 'Drill X200', uom: 'pcs', reason: 'other', notes: null });
    expect(ws.lines[1]).toMatchObject({ uom: 'box', reason: 'wrong_item', notes: 'scratched' });
    expect(ws.lines[2]).toMatchObject({ uom: 'pcs', reason: 'other', notes: null });
  });

  it('the new return is the first in the list and can be read back by id', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const a = await service.createReturn(input(1), actor);
    const b = await service.createReturn(input(1), actor);
    const list = await service.listReturns();
    expect(list.map((r) => r.id)).toEqual([b.returnRequest.id, a.returnRequest.id]);
    expect((await service.getReturnWorkspace(a.returnRequest.id)).returnRequest.id).toBe(a.returnRequest.id);
  });

  it('writes nothing to the DB while the connection is off', async () => {
    const prisma = { ...memoryPrisma(), returnRequest: fakePrisma().returnRequest };
    const { service } = build({ prisma });
    await service.createReturn(input(1), actor);
    expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    expect(prisma.returnRequest.findFirst).not.toHaveBeenCalled();
  });

  it('inserts one DB row for the tenant with every field of the return', async () => {
    const prisma = fakePrisma();
    const { service } = build({ prisma });
    const ws = await service.createReturn(input(2), actor);
    expect(prisma.returnRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ws.returnRequest.id, tenantId: 'tenant-a' } }),
    );
    expect(prisma.returnRequest.updateMany).not.toHaveBeenCalled();
    expect(prisma.returnRequest.create).toHaveBeenCalledTimes(1);
    const data = prisma.returnRequest.create.mock.calls[0]![0].data;
    expect(data).toEqual({
      id: ws.returnRequest.id,
      tenantId: 'tenant-a',
      returnNo: ws.returnRequest.returnNo,
      customerCompanyName: 'Acme',
      responsibleUser: 'Ivan I.',
      linkedOrderNo: 'SO-1',
      linkedOrderId: 'order-1',
      currencyCode: 'USD',
      status: 'requested',
      totalAmount: 'USD 20.00',
      linesJson: ws.lines,
      creditNoteJson: { issued: false, amount: null, issuedAt: null },
      timelineJson: ws.timeline,
    });
  });

  it('a failed DB insert fails the request and leaves no in-memory return, audit or alert', async () => {
    const prisma = fakePrisma();
    prisma.returnRequest.create.mockRejectedValueOnce(new Error('db down'));
    const { service } = build({ prisma });
    await expect(service.createReturn(input(1), actor)).rejects.toThrow('db down');
    expect(await service.listReturns()).toEqual([]);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(alerts.createAlert).not.toHaveBeenCalled();
  });

  it('records an audit event and raises an alert for the new return', async () => {
    const { service } = build();
    const ws = await service.createReturn(input(2, { linkedOrderNo: 'SO-77' }), actor);
    expect(audit.recordEvent).toHaveBeenCalledTimes(1);
    expect(audit.recordEvent).toHaveBeenCalledWith({
      actorUserId: 'user-1',
      actorLogin: 'ivan',
      action: 'return.created',
      entityType: 'return',
      entityId: ws.returnRequest.id,
      entityLabel: ws.returnRequest.returnNo,
      detail: { linkedOrderNo: 'SO-77', linesCount: 1 },
    });
    expect(alerts.createAlert).toHaveBeenCalledTimes(1);
    const alert = alerts.createAlert.mock.calls[0]![0];
    expect(alert).toMatchObject({
      severity: 'attention',
      category: 'return',
      entityType: 'return',
      entityId: ws.returnRequest.id,
      entityLabel: ws.returnRequest.returnNo,
    });
    expect(alert.title).toContain(ws.returnRequest.returnNo);
    expect(alert.detail).toContain('Acme');
    expect(alert.detail).toContain('1');
  });
});

// =============================================================================
describe('return numbers', () => {
  const year = () => new Date().getFullYear();

  it('start at 0001 for the first return of the year and count up', async () => {
    const { service } = build({ order: orderOf([drill(10)]) });
    const a = await service.createReturn(input(1), actor);
    const b = await service.createReturn(input(1), actor);
    expect(a.returnRequest.returnNo).toBe(`RMA-${year()}-0001`);
    expect(b.returnRequest.returnNo).toBe(`RMA-${year()}-0002`);
  });

  it('continue after the highest existing number, whatever the order or year', async () => {
    const prisma = fakePrisma([
      dbRow({ id: 'a', returnNo: 'RMA-2025-0007', createdAt: new Date('2025-03-01') }),
      dbRow({ id: 'b', returnNo: 'RMA-2026-0123', createdAt: new Date('2026-02-01') }),
      dbRow({ id: 'c', returnNo: 'RMA-2026-0042', createdAt: new Date('2026-03-01') }),
      dbRow({ id: 'd', returnNo: 'LEGACY-XYZ', createdAt: new Date('2026-04-01') }),
    ]);
    const { service } = build({ prisma, order: orderOf([drill(100)]) });
    const ws = await service.createReturn(input(1), actor);
    expect(ws.returnRequest.returnNo).toBe(`RMA-${year()}-0124`);
  });

  it('are zero padded to four digits and grow past them', async () => {
    const small = build({ prisma: fakePrisma([dbRow({ returnNo: 'RMA-2026-0009' })]), order: orderOf([drill(100)]) });
    expect((await small.service.createReturn(input(1), actor)).returnRequest.returnNo).toBe(`RMA-${year()}-0010`);
    const big = build({ prisma: fakePrisma([dbRow({ returnNo: 'RMA-2026-9999' })]), order: orderOf([drill(100)]) });
    expect((await big.service.createReturn(input(1), actor)).returnRequest.returnNo).toBe(`RMA-${year()}-10000`);
  });
});

// =============================================================================
describe('listReturns / getReturnWorkspace', () => {
  async function seeded() {
    const built = build({ order: orderOf([drill(100)]) });
    const a = await built.service.createReturn(
      input(1, { customerCompanyName: 'Acme Ltd', linkedOrderNo: 'SO-100' }),
      actor,
    );
    const b = await built.service.createReturn(
      input(1, { customerCompanyName: 'Beta GmbH', linkedOrderNo: 'SO-200' }),
      actor,
    );
    return { ...built, a, b };
  }

  it('lists list items (header only, no lines/timeline), newest first', async () => {
    const { service, a, b } = await seeded();
    const list = await service.listReturns();
    expect(list).toEqual([b.returnRequest, a.returnRequest]);
    expect(list[0]).not.toHaveProperty('lines');
    expect(list[0]).not.toHaveProperty('timeline');
  });

  it.each([undefined, '', '   '])('an empty query (%p) returns everything', async (q) => {
    const { service } = await seeded();
    expect(await service.listReturns(q)).toHaveLength(2);
  });

  it('finds by customer, case-insensitively and ignoring padding', async () => {
    const { service, a } = await seeded();
    const hit = await service.listReturns('  ACME ');
    expect(hit.map((r) => r.id)).toEqual([a.returnRequest.id]);
  });

  it('finds by return number and by linked order number', async () => {
    const { service, a, b } = await seeded();
    expect((await service.listReturns(a.returnRequest.returnNo.toLowerCase())).map((r) => r.id)).toEqual([a.returnRequest.id]);
    expect((await service.listReturns('so-200')).map((r) => r.id)).toEqual([b.returnRequest.id]);
  });

  it('searches across the fields as one text (return no + customer)', async () => {
    const { service, a } = await seeded();
    const hit = await service.listReturns(`${a.returnRequest.returnNo} acme`);
    expect(hit.map((r) => r.id)).toEqual([a.returnRequest.id]);
  });

  it('returns nothing when nothing matches', async () => {
    const { service } = await seeded();
    expect(await service.listReturns('zzz-nothing')).toEqual([]);
  });

  it('getReturnWorkspace returns exactly the asked return, even when it is not the first', async () => {
    const { service, a, b } = await seeded();
    const got = await service.getReturnWorkspace(a.returnRequest.id);
    expect(got.returnRequest.id).toBe(a.returnRequest.id);
    expect(got.returnRequest.customerCompanyName).toBe('Acme Ltd');
    expect((await service.getReturnWorkspace(b.returnRequest.id)).returnRequest.customerCompanyName).toBe('Beta GmbH');
  });

  it('getReturnWorkspace throws NotFound for an unknown id', async () => {
    const { service } = await seeded();
    await expect(service.getReturnWorkspace('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getReturnWorkspace throws NotFound when there are no returns at all', async () => {
    const { service } = build();
    await expect(service.getReturnWorkspace('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});

// =============================================================================
describe('loading from the database', () => {
  it('opens the connection on module init', async () => {
    const { service, prisma } = build();
    await service.onModuleInit();
    expect(prisma.connectIfConfigured).toHaveBeenCalledTimes(1);
  });

  it('reads only this tenant\'s rows, newest first, and maps every field', async () => {
    const prisma = fakePrisma([
      dbRow({ id: 'old', returnNo: 'RMA-2026-0001', createdAt: new Date('2026-01-01T10:00:00.000Z') }),
      dbRow({ id: 'new', returnNo: 'RMA-2026-0002', createdAt: new Date('2026-02-01T10:00:00.000Z'), status: 'approved', totalAmount: 'USD 5.00', currencyCode: 'EUR' }),
      dbRow({ id: 'foreign', tenantId: 'tenant-b' }),
    ]);
    const { service } = build({ prisma });
    const list = await service.listReturns();
    expect(prisma.returnRequest.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a' },
      orderBy: { createdAt: 'desc' },
    });
    expect(list.map((r) => r.id)).toEqual(['new', 'old']);
    expect(list[0]).toEqual({
      id: 'new',
      returnNo: 'RMA-2026-0002',
      status: 'approved',
      customerCompanyName: 'Acme',
      responsibleUser: 'Ivan I.',
      linkedOrderNo: 'SO-1',
      linkedOrderId: 'order-1',
      totalAmount: 'USD 5.00',
      currencyCode: 'EUR',
      linesCount: 1,
      createdAt: '2026-02-01T10:00:00.000Z',
    });
    const ws = await service.getReturnWorkspace('new');
    expect(ws.lines).toHaveLength(1);
    expect(ws.lines[0]!.productName).toBe('Drill X200');
    expect(ws.creditNote).toEqual({ issued: false, amount: null, issuedAt: null });
    expect(ws.timeline).toHaveLength(1);
  });

  it('a row without JSON columns loads as no lines, no credit note, no timeline', async () => {
    const prisma = fakePrisma([dbRow({ linesJson: null, creditNoteJson: null, timelineJson: null })]);
    const { service } = build({ prisma });
    const ws = await service.getReturnWorkspace('ret-1');
    expect(ws.lines).toEqual([]);
    expect(ws.returnRequest.linesCount).toBe(0);
    expect(ws.creditNote).toStrictEqual({ issued: false, amount: null, issuedAt: null });
    expect(ws.timeline).toEqual([]);
  });

  it('keeps stored credit note and timeline as they are', async () => {
    const credit = { issued: true, amount: 'USD 20.00', issuedAt: '2026-01-05T00:00:00.000Z' };
    const tl = [{ at: 'x', label: 'y', actor: 'z' }];
    const prisma = fakePrisma([dbRow({ creditNoteJson: credit, timelineJson: tl })]);
    const { service } = build({ prisma });
    const ws = await service.getReturnWorkspace('ret-1');
    expect(ws.creditNote).toEqual(credit);
    expect(ws.timeline).toEqual(tl);
  });

  it('a failed first load is not cached: the next call retries', async () => {
    const prisma = fakePrisma([dbRow()]);
    prisma.returnRequest.findMany.mockRejectedValueOnce(new Error('db down'));
    const { service } = build({ prisma });
    await expect(service.listReturns()).rejects.toThrow('db down');
    expect(await service.listReturns()).toHaveLength(1);
  });

  it('concurrent first calls share one load', async () => {
    const prisma = fakePrisma([dbRow()]);
    const { service } = build({ prisma });
    await Promise.all([service.listReturns(), service.listReturns()]);
    expect(prisma.returnRequest.findMany).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
describe('updateReturnStatus - what a status change does', () => {
  async function fresh(opts: Parameters<typeof build>[0] = {}) {
    const built = build({ order: orderOf([drill(100)]), ...opts });
    const created = await built.service.createReturn(input(2), actor);
    return { ...built, id: created.returnRequest.id, created };
  }

  it('unknown id is NotFound and nothing is audited', async () => {
    const { service } = await fresh();
    audit.recordEvent.mockClear();
    await expect(service.updateReturnStatus('nope', 'approved', actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('changes only the asked return, not the newest one', async () => {
    const built = build({ order: orderOf([drill(100)]) });
    const older = await built.service.createReturn(input(1), actor);
    const newer = await built.service.createReturn(input(1), actor);
    await built.service.updateReturnStatus(older.returnRequest.id, 'approved', actor);
    const list = await built.service.listReturns();
    const byId = Object.fromEntries(list.map((r) => [r.id, r.status]));
    expect(byId[older.returnRequest.id]).toBe('approved');
    expect(byId[newer.returnRequest.id]).toBe('requested');
    expect(list).toHaveLength(2);
    expect((await built.service.getReturnWorkspace(older.returnRequest.id)).returnRequest.status).toBe('approved');
  });

  it('refusing an illegal move changes nothing and names the allowed moves', async () => {
    const { service, id } = await fresh();
    audit.recordEvent.mockClear();
    const err = await rejection(service.updateReturnStatus(id, 'credited', actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(String(err.message)).toContain('requested');
    expect(String(err.message)).toContain('credited');
    expect(String(err.message)).toContain('approved, rejected');
    expect((await service.getReturnWorkspace(id)).returnRequest.status).toBe('requested');
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('a finished return says there is nothing allowed', async () => {
    const { service, id } = await fresh();
    await walk(service, id, 'rejected');
    const err = await rejection(service.updateReturnStatus(id, 'approved', actor));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(String(err.message)).toMatch(/none/i);
  });

  it('keeps lines and header, copies them, and puts the new event on top of the old timeline', async () => {
    const { service, id, created } = await fresh();
    const before = await service.getReturnWorkspace(id);
    const out = await service.updateReturnStatus(id, 'approved', actor, 'looks fine');
    expect(out.lines).toEqual(before.lines);
    expect(out.lines[0]).not.toBe(before.lines[0]);
    expect(out.returnRequest).toEqual({ ...before.returnRequest, status: 'approved' });
    expect(out.timeline).toHaveLength(2);
    expect(out.timeline[1]).toEqual(created.timeline[0]);
    expect(out.timeline[1]).not.toBe(before.timeline[0]);
    expect(out.timeline[0]!.actor).toBe('Ivan I.');
    expect(Number.isNaN(Date.parse(out.timeline[0]!.at))).toBe(false);
    expect(out.timeline[0]!.label).toContain('requested');
    expect(out.timeline[0]!.label).toContain('approved');
    expect(out.timeline[0]!.label).toContain('looks fine');
    // the old snapshot is not mutated
    expect(before.returnRequest.status).toBe('requested');
    expect(before.timeline).toHaveLength(1);
  });

  it('without notes the timeline label has no empty brackets', async () => {
    const { service, id } = await fresh();
    const out = await service.updateReturnStatus(id, 'approved', actor);
    expect(out.timeline[0]!.label).not.toContain('(');
    expect(out.timeline[0]!.label).toContain('approved');
  });

  it('records an audit event with old and new status', async () => {
    const { service, id, created } = await fresh();
    audit.recordEvent.mockClear();
    await service.updateReturnStatus(id, 'approved', actor);
    expect(audit.recordEvent).toHaveBeenCalledTimes(1);
    expect(audit.recordEvent).toHaveBeenCalledWith({
      actorUserId: 'user-1',
      actorLogin: 'ivan',
      action: 'return.status_changed',
      entityType: 'return',
      entityId: id,
      entityLabel: created.returnRequest.returnNo,
      detail: { oldStatus: 'requested', newStatus: 'approved' },
    });
  });

  it('persists the change with a tenant-scoped update (no new insert)', async () => {
    const prisma = fakePrisma();
    const { service, id } = await fresh({ prisma });
    prisma.returnRequest.create.mockClear();
    await service.updateReturnStatus(id, 'approved', actor, 'ok');
    expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    expect(prisma.returnRequest.updateMany).toHaveBeenCalledTimes(1);
    const arg = prisma.returnRequest.updateMany.mock.calls[0]![0];
    expect(arg.where).toEqual({ id, tenantId: 'tenant-a' });
    expect(arg.data.status).toBe('approved');
    expect(arg.data.totalAmount).toBe('USD 20.00');
    expect(arg.data.linesJson).toHaveLength(1);
    expect(arg.data.timelineJson).toHaveLength(2);
    expect(arg.data.creditNoteJson).toEqual({ issued: false, amount: null, issuedAt: null });
    expect(prisma.table[0]!.status).toBe('approved');
  });

  it('if the row is gone from the DB the change fails with NotFound and is not audited or applied', async () => {
    const prisma = fakePrisma([dbRow()]);
    const { service } = build({ prisma });
    // the row exists for findFirst, but the scoped update touches 0 rows
    prisma.returnRequest.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.updateReturnStatus('ret-1', 'approved', actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect((await service.getReturnWorkspace('ret-1')).returnRequest.status).toBe('requested');
  });

  it('a record unknown to the DB is inserted instead of updated', async () => {
    const prisma = fakePrisma([dbRow()]);
    const { service } = build({ prisma });
    await service.getReturnWorkspace('ret-1'); // load into memory
    prisma.table.length = 0; // row disappears from the DB
    prisma.returnRequest.create.mockClear();
    await service.updateReturnStatus('ret-1', 'approved', actor);
    expect(prisma.returnRequest.updateMany).not.toHaveBeenCalled();
    expect(prisma.returnRequest.create).toHaveBeenCalledTimes(1);
    expect(prisma.returnRequest.create.mock.calls[0]![0].data).toMatchObject({
      id: 'ret-1',
      tenantId: 'tenant-a',
      status: 'approved',
      currencyCode: 'USD',
    });
  });
});

// =============================================================================
describe('updateReturnStatus - crediting', () => {
  async function toReceived(opts: Parameters<typeof build>[0] = {}) {
    const built = build({ order: orderOf([drill(100)]), ...opts });
    const created = await built.service.createReturn(input(2), actor);
    const id = created.returnRequest.id;
    await walk(built.service, id, 'approved', 'in_transit', 'received');
    return { ...built, id };
  }

  it('crediting issues a credit note for exactly the return total, with its own timeline entry', async () => {
    const { service, id } = await toReceived();
    const out = await service.updateReturnStatus(id, 'credited', actor);
    expect(out.returnRequest.status).toBe('credited');
    expect(out.creditNote.issued).toBe(true);
    expect(out.creditNote.amount).toBe('USD 20.00');
    expect(Number.isNaN(Date.parse(out.creditNote.issuedAt as string))).toBe(false);
    // newest first: credit note entry, status entry, then the older history
    expect(out.timeline).toHaveLength(6);
    expect(out.timeline[0]!.label).toContain('USD 20.00');
    expect(out.timeline[0]!.actor).toBe('Ivan I.');
    expect(Number.isNaN(Date.parse(out.timeline[0]!.at))).toBe(false);
    expect(out.timeline[1]!.label).toContain('credited');
    expect(out.timeline[1]!.label).not.toContain('USD 20.00');
  });

  it('other status changes issue no credit note', async () => {
    const { service, id } = await toReceived();
    const rejected = await service.updateReturnStatus(id, 'rejected', actor);
    expect(rejected.creditNote).toEqual({ issued: false, amount: null, issuedAt: null });
    expect(rejected.timeline).toHaveLength(5);
  });

  it('every earlier step leaves the credit note empty', async () => {
    const built = build({ order: orderOf([drill(100)]) });
    const created = await built.service.createReturn(input(2), actor);
    const id = created.returnRequest.id;
    for (const s of ['approved', 'in_transit', 'received'] as ReturnStatus[]) {
      const out = await built.service.updateReturnStatus(id, s, actor);
      expect(out.creditNote.issued).toBe(false);
      expect(out.creditNote.amount).toBeNull();
    }
  });

  it('an already issued credit note is never overwritten or duplicated', async () => {
    const prisma = fakePrisma([
      dbRow({
        status: 'received',
        creditNoteJson: { issued: true, amount: 'USD 1.00', issuedAt: '2026-01-02T00:00:00.000Z' },
      }),
    ]);
    const { service } = build({ prisma });
    const out = await service.updateReturnStatus('ret-1', 'credited', actor);
    expect(out.creditNote).toEqual({ issued: true, amount: 'USD 1.00', issuedAt: '2026-01-02T00:00:00.000Z' });
    expect(out.timeline).toHaveLength(2); // old entry + status entry, no "credit note issued"
  });

  it('with a DB and a finance ledger the ledger does the crediting and the service reloads from the DB', async () => {
    const prisma = fakePrisma();
    const ledger = { applyReturnCredit: jest.fn() };
    const { service, id } = await toReceived({ prisma, ledger });
    ledger.applyReturnCredit.mockImplementation(async () => {
      prisma.table[0]!.status = 'credited';
      prisma.table[0]!.creditNoteJson = { issued: true, amount: 'USD 20.00', issuedAt: '2026-05-01T00:00:00.000Z' };
    });
    prisma.returnRequest.updateMany.mockClear();
    audit.recordEvent.mockClear();
    const findManyBefore = prisma.returnRequest.findMany.mock.calls.length;

    const out = await service.updateReturnStatus(id, 'credited', actor, 'final', 'op-key-1');

    expect(ledger.applyReturnCredit).toHaveBeenCalledWith(id, actor, 'op-key-1', 'final');
    expect(prisma.returnRequest.findMany.mock.calls.length).toBe(findManyBefore + 1);
    expect(out.returnRequest.status).toBe('credited');
    expect(out.creditNote.amount).toBe('USD 20.00');
    // the service itself neither writes the row nor audits - the ledger owns that
    expect(prisma.returnRequest.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('the ledger is used only for the credited step', async () => {
    const prisma = fakePrisma();
    const ledger = { applyReturnCredit: jest.fn() };
    const built = build({ prisma, ledger, order: orderOf([drill(100)]) });
    const created = await built.service.createReturn(input(2), actor);
    await walk(built.service, created.returnRequest.id, 'approved', 'in_transit', 'received');
    expect(ledger.applyReturnCredit).not.toHaveBeenCalled();
  });

  it('without a DB connection the ledger is not used even if present', async () => {
    const ledger = { applyReturnCredit: jest.fn() };
    const { service, id } = await toReceived({ ledger });
    const out = await service.updateReturnStatus(id, 'credited', actor);
    expect(ledger.applyReturnCredit).not.toHaveBeenCalled();
    expect(out.creditNote.issued).toBe(true);
  });

  it('with a DB but no ledger the credit note is issued by the service itself', async () => {
    const prisma = fakePrisma();
    const { service, id } = await toReceived({ prisma });
    const out = await service.updateReturnStatus(id, 'credited', actor);
    expect(out.creditNote).toMatchObject({ issued: true, amount: 'USD 20.00' });
    expect(prisma.table[0]!.creditNoteJson).toMatchObject({ issued: true, amount: 'USD 20.00' });
    expect(prisma.table[0]!.status).toBe('credited');
  });

  it('a failing ledger leaves the return un-credited and propagates the error', async () => {
    const prisma = fakePrisma();
    const ledger = { applyReturnCredit: jest.fn().mockRejectedValue(new Error('ledger down')) };
    const { service, id } = await toReceived({ prisma, ledger });
    await expect(service.updateReturnStatus(id, 'credited', actor)).rejects.toThrow('ledger down');
    expect((await service.getReturnWorkspace(id)).returnRequest.status).toBe('received');
  });
});
