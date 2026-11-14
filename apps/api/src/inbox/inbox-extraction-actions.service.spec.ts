import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { InboxExtractionActionsService } from './inbox-extraction-actions.service';
import { canonicalReviewJson } from './extraction/inbox-extraction-review-snapshot';

jest.mock('./extraction/inbox-extraction-source.service', () => ({
  InboxExtractionSourceService: class {},
}));
jest.mock('../attachments/attachments.service', () => ({
  AttachmentsService: class {},
}));
jest.mock('../email/email-connector-access.service', () => ({
  EmailConnectorAccessService: class {},
}));
jest.mock('../settings/email-extraction-settings.service', () => ({
  EmailExtractionSettingsService: class {},
}));
jest.mock('../rfqs/rfqs.service', () => ({ RfqsService: class {} }));
jest.mock('../sales-orders/sales-orders.service', () => ({ SalesOrdersService: class {} }));
jest.mock('../quotations/quotations.service', () => ({ QuotationsService: class {} }));

function harness() {
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId: 'actions-unit',
    login: 'synthetic',
    displayName: 'Synthetic',
    roles: ['sales'],
    permissions: [
      'inbox.read',
      'inbox.write',
      'products.read',
      'companies.read',
      'rfq.read',
      'rfq.write',
      'products.write',
    ],
  };
  const ids = {
    thread: randomUUID(),
    message: randomUUID(),
    review: randomUUID(),
    item: randomUUID(),
    company: randomUUID(),
    product: randomUUID(),
    task: randomUUID(),
    capture: randomUUID(),
  };
  const facts = {
    sku: 'SAVED-SKU',
    mpn: null,
    brand: null,
    description: 'Reviewed description',
    quantity: '2.5',
    unit: 'pcs',
    unitPrice: '13.123456',
    currencyCode: 'EUR',
  };
  const frame: any = {
    actor,
    snapshot: {
      threadId: ids.thread,
      messageId: ids.message,
      sourceHash: 'a'.repeat(64),
    },
    job: { id: randomUUID(), generation: 1 },
    review: {
      id: ids.review,
      revision: 2,
      generation: 1,
      originalSnapshotHash: 'b'.repeat(64),
      sourceSchemaVersion: 2,
    },
    state: {
      counterparty: {
        revision: 1,
        choice: {
          kind: 'company',
          companyId: ids.company,
          contactId: null,
          selection: 'manual',
        },
        reason: 'Selected by operator',
      },
      items: [
        {
          itemId: ids.item,
          revision: 1,
          disposition: 'confirmed',
          facts,
          productChoice: {
            kind: 'catalog',
            productId: ids.product,
            selection: 'manual',
          },
          reason: null,
        },
      ],
    },
    original: {
      items: [
        {
          id: ids.item,
          rawText: 'original SKU quote',
          quantity: '2',
          evidence: { quote: 'original SKU quote' },
        },
      ],
    },
  };
  let clock = new Date('2026-10-12T10:00:00.000Z'),
    visible = true,
    loseAck = false;
  const rows: any[] = [];
  const proposal: any = { id: randomUUID(), revision: 1, kind: 'product', originalItemId: ids.item, status: 'proposed',
    payloadJson: { kind: 'product', value: { name: 'Proposed', sku: null, mpn: null, brand: null, description: null, unit: 'pcs' } } };
  const find = ({ where }: any) =>
    rows.find(
      (row) =>
        row.tenantId === where.tenantId &&
        (!where.OR || where.OR.some((part: any) => row.prepareOperationId === part.prepareOperationId ||
          (part.confirmOperationId && row.confirmOperationId === part.confirmOperationId))) &&
        (!where.prepareOperationId ||
          row.prepareOperationId === where.prepareOperationId) &&
        (!where.confirmOperationId || row.confirmOperationId === where.confirmOperationId) &&
        (!where.committedAt || row.committedAt !== null) &&
        (!where.id || row.id === where.id),
    ) ?? null;
  const tx: any = {
    $queryRaw: jest.fn(async () => [{ now: clock }]),
    $executeRaw: jest.fn(async () => 1),
    emailExtractionAction: {
      findMany: jest.fn(async ({ where }) => rows.filter(row => row.tenantId === where.tenantId &&
        row.reviewId === where.reviewId && row.committedAt !== null)),
      findFirst: jest.fn(async (args) => find(args)),
      findFirstOrThrow: jest.fn(async (args) => {
        const row = find(args);
        if (!row) throw Error('missing');
        return row;
      }),
      create: jest.fn(async ({ data }) => {
        const row = {
          id: randomUUID(),
          ...structuredClone(data),
          committedAt: null,
          receiptJson: null,
          prepareOperationId: data.prepareOperationId.toLowerCase(),
        };
        rows.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }) => {
        const row = rows.find((entry) => entry.id === where.tenantId_id.id);
        Object.assign(row, data, { confirmOperationId: data.confirmOperationId.toLowerCase() });
        return row;
      }),
    },
    emailExtractionEntityProposal: { findFirst: jest.fn(async () => proposal) },
    crmCompany: {
      findFirst: jest.fn(async () => (visible ? { id: ids.company } : null)),
    },
    crmContact: { findFirst: jest.fn(async () => null) },
    catalogProduct: { findFirst: jest.fn(async () => ({ id: ids.product })) },
    authUser: {
      findFirst: jest.fn(async () => ({
        id: actor.id,
        principalType: 'human',
        rolesJson: ['sales'],
      })),
    },
    authRole: { findFirst: jest.fn(async () => ({ code: 'sales' })) },
    salesIntakeThread: {
      findFirstOrThrow: jest.fn(async () => ({
        id: ids.thread,
        ownerUserId: actor.id,
        linkedEntityType: 'task',
        linkedEntityId: ids.task,
      })),
    },
    salesRfq: { findFirst: jest.fn(async () => null) },
    captureRecord: {
      findFirst: jest.fn(async () => ({
        id: ids.capture,
        controlledTaskId: ids.task,
        primaryEntityType: 'inbox_thread',
        primaryEntityId: ids.thread,
        version: 1,
      })),
    },
    task: {
      findFirst: jest.fn(async () => ({
        id: ids.task,
        assigneeId: actor.id,
        status: 'open',
        updatedAt: new Date('2026-10-11T00:00:00.000Z'),
      })),
    },
  };
  frame.tx = tx;
  const reviews = {
    fenceActionSource: jest.fn(async (_tx, _thread, _message, who) => ({
      ...frame,
      actor: who,
    })),
    fenceActionLookup: jest.fn(async () => undefined),
    assertActionWriteAuthority: jest.fn(async () => undefined),
    assertActionSourceCurrent: jest.fn(async (_frame, expected) => {
      if (
        expected.expectedGeneration !== frame.job.generation ||
        expected.expectedReviewRevision !== frame.review.revision
      )
        throw new ConflictException('stale source/review');
    }),
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn(async (work) => {
      const result = await work(tx);
      if (loseAck) {
        loseAck = false;
        throw new Error('lost acknowledgement after commit');
      }
      return result;
    }),
  };
  const products = { createProductInTransaction: jest.fn(async () => ({ product: { id: ids.product, defaultName: 'Created', internalCode: '' } })),
    publishCommittedProduct: jest.fn() };
  const audit = { recordEventDurably: jest.fn(async () => ({ id: randomUUID() })), rememberEvent: jest.fn() };
  let nativeRfq: any = null;
  tx.salesRfq.findFirst.mockImplementation(async () => nativeRfq);
  const rfqs = {
    createReviewedThreadInTransaction: jest.fn(async (_thread, input, _actor, client) => {
      expect(client).toBe(tx);
      nativeRfq = { id: randomUUID(), requesterCompanyId: ids.company };
      return { workspace: { rfq: { id: nativeRfq.id, rfqNo: 'RFQ-2026-0001' },
        lines: input.lines.map(line => ({ ...line, id: randomUUID() })) },
        event: { id: randomUUID() }, beforeVersion: null, afterVersion: clock.toISOString() };
    }),
    appendReviewedLinesInTransaction: jest.fn(),
    publishCommittedRfq: jest.fn(),
  };
  let nativeQuotation: any = null;
  tx.salesQuotation = { findFirst: jest.fn(async () => nativeQuotation) };
  let basis = 'initial';
  const quotations = {
    prepareReviewedQuotationInTransaction: jest.fn(async (command, _actor, client) => {
      expect(client).toBe(tx);
      return { target: command.target ? { ...command.target, updatedAt: clock.toISOString(), linesHash: 'c'.repeat(64), lineIds: ['existing'], headerHash: 'd'.repeat(64) } : null,
        draft: {}, basisHash: basis, effects: { quotation: { operation: command.kind.split('.')[1] }, pricing: { subtotal: 'EUR 38.13', costBaseline: 'EUR 20.00', marginPercent: 30 }, linkedRfqId: command.linkedRfqId ?? null } };
    }),
    applyReviewedQuotationInTransaction: jest.fn(async (command, _preview, _actor, client) => {
      expect(client).toBe(tx);
      nativeQuotation = { id: randomUUID(), requesterCompanyId: ids.company };
      const lines = command.lines.map(line => ({ ...line, id: randomUUID() }));
      return { workspace: { quotation: { id: nativeQuotation.id, quotationNo: 'QT-2026-0001', linkedRfqId: null },
        currentRevision: { revisionId: `${nativeQuotation.id}-r1`, revisionNo: 1, lines } }, addedLineIds: lines.map(line => line.id),
        event: { id: randomUUID() }, beforeVersion: null, afterVersion: 'e'.repeat(64) };
    }), publishCommittedQuotation: jest.fn(),
  };
  const service = new InboxExtractionActionsService(
    prisma as never,
    reviews as never,
    products as never, {} as never, audit as never, rfqs as never, quotations as never,
  );
  const command = () => ({
    operationId: randomUUID(),
    reviewId: ids.review,
    expectedGeneration: 1,
    expectedSourceHash: 'a'.repeat(64),
    expectedOriginalHash: 'b'.repeat(64),
    expectedReviewRevision: 2,
    expectedCounterpartyRevision: 1,
    items: [{ originalItemId: ids.item, expectedRevision: 1 }],
    kind: 'rfq.create',
    operatorInput: {
      responsibleUserId: actor.id,
      responsibleRoleCode: 'sales',
      nextAction: 'Review sourcing',
      sourceNotes: 'Selected by operator',
    },
  });
  return {
    ids,
    actor,
    frame,
    tx,
    reviews,
    rows,
    command,
    service,
    products, audit, rfqs, quotations,
    changeQuotationBasis: () => { basis = 'changed'; },
    quotationCommand: () => {
      actor.permissions.push('quotation.read', 'quotation.manage');
      return { ...command(), kind: 'quotation.create', operatorInput: {
        responsibleUserId: actor.id, currencyCode: 'EUR', validUntil: '2030-12-31', incoterm: 'EXW',
        paymentTerms: 'Net 30', notes: 'Explicit operator terms', linkedRfqId: null,
        sellingPrices: [{ originalItemId: ids.item, unitPrice: '15.25', reason: 'Customer selling price explicitly confirmed' }],
      } };
    },
    canonicalCommand: () => {
      frame.state.items[0].productChoice = { kind: 'proposal', proposalId: proposal.id };
      return { ...command(), kind: 'product.create', proposal: { id: proposal.id, expectedRevision: proposal.revision },
        operatorInput: { defaultName: 'Explicit', baseUom: 'pcs', isActive: true, internalCode: '', manufacturerPartNumber: null,
          brand: '', manufacturer: '', category: '', description: '', tracksSerial: false, tracksBatch: false } };
    },
    confirm: (raw: unknown, who = actor) => service.confirm(ids.thread, ids.message, who, raw),
    prepare: (raw: unknown, who = actor) =>
      service.prepare(ids.thread, ids.message, who, raw),
    lookup: (raw: unknown, who = actor) =>
      service.lookup(ids.thread, ids.message, who, raw),
    advance: () => {
      clock = new Date(clock.getTime() + 16 * 60_000);
    },
    hide: () => {
      visible = false;
    },
    loseAck: () => {
      loseAck = true;
    },
  };
}

describe('Durable extraction action preparation', () => {
  it('keeps supplier facts separate from explicit customer selling price and atomically calls only the Quotation adapter', async () => {
    const h = harness(), command = h.quotationCommand();
    const prepared: any = await h.prepare(command);
    expect(prepared.prepared.items[0].reviewed.facts.unitPrice).toBe('13.123456');
    expect(prepared.prepared.nativeInput.quotationCommand.lines[0]).toMatchObject({ productId: h.ids.product, customerPrice: { unitPrice: 15.25, reason: expect.any(String) } });
    expect(prepared.prepared.effects.pricing.costBaseline).toBeNull();
    const confirm = { actionId: prepared.actionId, preparedHash: prepared.preparedHash, operationId: randomUUID(), confirmed: true };
    const applied: any = await h.confirm(confirm);
    expect(applied.receipt.canonical.entityType).toBe('quotation');
    expect(h.quotations.applyReviewedQuotationInTransaction).toHaveBeenCalledTimes(1);
    expect(h.rfqs.createReviewedThreadInTransaction).not.toHaveBeenCalled();
    expect(await h.confirm(confirm)).toMatchObject({ receipt: applied.receipt });
    expect(h.quotations.applyReviewedQuotationInTransaction).toHaveBeenCalledTimes(1);
  });

  it('requires exact explicit sale-price membership/precision and refuses native money overflow', async () => {
    const h = harness(), command = h.quotationCommand();
    await expect(h.prepare({ ...command, operatorInput: { ...command.operatorInput, sellingPrices: [] } })).rejects.toMatchObject({ status: 400 });
    command.operatorInput.sellingPrices[0].unitPrice = '13.123456';
    await expect(h.prepare(command)).rejects.toMatchObject({ status: 400 });
    command.operatorInput.sellingPrices[0].unitPrice = '0';
    await expect(h.prepare(command)).rejects.toMatchObject({ status: 400 });
    command.operatorInput.sellingPrices[0].unitPrice = '1000000000';
    h.frame.state.items[0].facts.quantity = '1000000000';
    await expect(h.prepare(command)).rejects.toMatchObject({ status: 400 });
    expect(h.quotations.applyReviewedQuotationInTransaction).not.toHaveBeenCalled();
  });

  it('rejects changed Quotation price/VAT basis and lost current management permission', async () => {
    const h = harness(), prepared: any = await h.prepare(h.quotationCommand());
    const confirm = { actionId: prepared.actionId, preparedHash: prepared.preparedHash, operationId: randomUUID(), confirmed: true };
    h.changeQuotationBasis();
    await expect(h.confirm(confirm)).rejects.toMatchObject({ status: 409 });
    h.actor.permissions = h.actor.permissions.filter(permission => permission !== 'quotation.manage');
    await expect(h.confirm(confirm)).rejects.toMatchObject({ status: 403 });
    expect(h.quotations.applyReviewedQuotationInTransaction).not.toHaveBeenCalled();
  });
  it('stores exact originals, reviewed facts and full RFQ/task/capture/handoff effects without a business write', async () => {
    const h = harness();
    const result = await h.prepare(h.command());
    expect(result).toMatchObject({
      status: 'prepared',
      eligibility: { eligible: true },
      prepared: {
        items: [
          {
            original: {
              quantity: '2',
              evidence: { quote: 'original SKU quote' },
            },
            reviewed: { facts: { quantity: '2.5', unitPrice: '13.123456' } },
          },
        ],
        nativeInput: {
          lines: [
            {
              productId: h.ids.product,
              quantity: '2.5',
              requestedText: 'Reviewed description',
              uom: 'pcs',
            },
          ],
        },
        effects: {
          rfq: { status: 'new', lineCount: 1 },
          capture: { id: h.ids.capture },
          task: { id: h.ids.task },
          handoff: { operation: 'none' },
        },
      },
    });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].expiresAt.getTime() - h.rows[0].createdAt.getTime()).toBe(
      900000,
    );
    expect(h.rows[0].consumptionAnchorsJson).toEqual([
      {
        reviewId: h.ids.review,
        originalItemId: h.ids.item,
        family: 'rfq',
        targetScope: 'new-document',
      },
    ]);
  });
  it.each(['task', 'capture'])('U3 R2 prepare accepts the exact current persisted %s link', async kind => {
    const h = harness();
    h.tx.salesIntakeThread.findFirstOrThrow.mockResolvedValue({ id: h.ids.thread, ownerUserId: h.actor.id,
      linkedEntityType: kind, linkedEntityId: kind === 'task' ? h.ids.task : h.ids.capture });
    expect(await h.prepare(h.command())).toMatchObject({ status: 'prepared', prepared: { effects: { capture: { id: h.ids.capture }, task: { id: h.ids.task } } } });
  });

  it.each(['task', 'capture', 'quotation', 'other-primary', 'source-drift'])('U3 R2 prepare denies unrelated %s ancestry without intent/effect', async kind => {
    const h = harness();
    if (kind === 'other-primary') h.tx.captureRecord.findFirst.mockResolvedValue({ id: h.ids.capture,
      controlledTaskId: h.ids.task, primaryEntityType: 'quotation', primaryEntityId: randomUUID(), version: 1 });
    else if (kind === 'source-drift') h.tx.captureRecord.findFirst.mockResolvedValueOnce({ id: h.ids.capture,
      controlledTaskId: h.ids.task, primaryEntityType: 'inbox_thread', primaryEntityId: h.ids.thread, version: 1 }).mockResolvedValueOnce(null);
    else h.tx.salesIntakeThread.findFirstOrThrow.mockResolvedValue({ id: h.ids.thread, ownerUserId: h.actor.id,
      linkedEntityType: kind, linkedEntityId: randomUUID() });
    await expect(h.prepare(h.command())).rejects.toThrow();
    expect(h.rows).toHaveLength(0);
    expect(h.rfqs.createReviewedThreadInTransaction).not.toHaveBeenCalled();
  });

  it('U3 R4 prepare keeps a task SHARE fence while confirm owns UPDATE before its native writer', async () => {
    const h = harness(), p: any = await h.prepare(h.command());
    const sql = (call: any[]) => Array.isArray(call[0]) ? call[0].join('?') : String(call[0]?.sql ?? call[0]);
    const prepareTaskCalls = h.tx.$queryRaw.mock.calls.filter((call: any[]) => sql(call).includes('FROM tasks'));
    expect(prepareTaskCalls.length).toBeGreaterThan(0);
    expect(prepareTaskCalls.every((call: any[]) => sql(call).includes('FOR SHARE'))).toBe(true);
    h.tx.$queryRaw.mockClear();
    await h.confirm({ actionId: p.actionId, preparedHash: p.preparedHash, operationId: randomUUID(), confirmed: true });
    const calls = h.tx.$queryRaw.mock.calls;
    const taskIndex = calls.findIndex((call: any[]) => sql(call).includes('FROM tasks'));
    expect(taskIndex).toBeGreaterThanOrEqual(0);
    expect(sql(calls[taskIndex])).toContain('FOR UPDATE');
    expect(calls.filter((call: any[]) => sql(call).includes('FROM tasks') && sql(call).includes('FOR SHARE'))).toHaveLength(0);
    expect(h.tx.$queryRaw.mock.invocationCallOrder[taskIndex]).toBeLessThan(h.rfqs.createReviewedThreadInTransaction.mock.invocationCallOrder[0]);
  });

  it('U3 confirms a reviewed RFQ through the caller transaction and replays its immutable receipt', async () => {
    const h = harness(), p: any = await h.prepare(h.command());
    const request = { actionId: p.actionId, preparedHash: p.preparedHash, operationId: randomUUID(), confirmed: true };
    const applied: any = await h.confirm(request);
    expect(applied.status).toBe('applied');
    expect(applied.receipt).toMatchObject({ kind: 'rfq.create', source: { threadId: h.ids.thread },
      review: { id: h.ids.review }, canonical: { entityType: 'rfq' } });
    expect(await h.confirm(request)).toEqual(applied);
    expect(h.rfqs.createReviewedThreadInTransaction).toHaveBeenCalledTimes(1);
    expect(h.rfqs.createReviewedThreadInTransaction).toHaveBeenCalledWith(h.ids.thread,
      expect.objectContaining({ requesterCompanyId: h.ids.company,
        lines: [{ productId: h.ids.product, requestedText: 'Reviewed description', quantity: 2.5, uom: 'pcs' }] }),
      h.actor, h.tx, expect.objectContaining({ originalItemIds: [h.ids.item] }));
  });
  it.each(['Operator annotation', '', '  Operator annotation  '])('retains RFQ notes %p and source notes through prepare and native confirmation', async notes => {
    const h = harness(), command = h.command();
    const prepared: any = await h.prepare({ ...command, operatorInput: {
      ...command.operatorInput, notes,
    } });
    const expected = { notes, sourceNotes: command.operatorInput.sourceNotes };

    expect(prepared.prepared.operatorInput).toMatchObject(expected);
    expect(prepared.prepared.nativeInput).toMatchObject(expected);
    expect(h.rows[0].preparedJson).toMatchObject({ operatorInput: expected, nativeInput: expected });
    expect(h.rfqs.createReviewedThreadInTransaction).not.toHaveBeenCalled();

    const request = { actionId: prepared.actionId, preparedHash: prepared.preparedHash,
      operationId: randomUUID(), confirmed: true };
    const applied = await h.confirm(request);
    expect(applied.status).toBe('applied');
    expect(h.rfqs.createReviewedThreadInTransaction).toHaveBeenCalledWith(h.ids.thread,
      expect.objectContaining(expected), h.actor, h.tx, expect.any(Object));
    expect(await h.confirm(request)).toEqual(applied);
    expect(h.rfqs.createReviewedThreadInTransaction).toHaveBeenCalledTimes(1);
  });
  it('binds separately supplied RFQ notes to the prepared payload hash', async () => {
    const h = harness(), command = h.command();
    const prepared: any = await h.prepare({ ...command, operatorInput: {
      ...command.operatorInput, notes: 'Original annotation',
    } });

    await expect(h.prepare({ ...command, operatorInput: {
      ...command.operatorInput, notes: 'Changed annotation',
    } })).rejects.toMatchObject({ status: 409 });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].preparedHash).toBe(prepared.preparedHash);
    expect(h.rows[0].preparedJson).toMatchObject({
      operatorInput: { notes: 'Original annotation', sourceNotes: command.operatorInput.sourceNotes },
    });
    expect(h.rfqs.createReviewedThreadInTransaction).not.toHaveBeenCalled();
  });
  it('U3 exact-set preparation recovers the first receipt and consumes another stable operation without another effect', async () => {
    const h = harness(), command = h.command(), first: any = await h.prepare(command),
      second: any = await h.prepare({ ...command, operationId: randomUUID() });
    const request = (p: any) => ({ actionId: p.actionId, preparedHash: p.preparedHash, operationId: randomUUID(), confirmed: true });
    const applied: any = await h.confirm(request(first)), replay = request(second);
    expect(await h.confirm(replay)).toMatchObject({ status: 'applied', receipt: applied.receipt });
    expect(await h.confirm(replay)).toMatchObject({ receipt: applied.receipt });
    expect(h.rfqs.createReviewedThreadInTransaction).toHaveBeenCalledTimes(1);
  });
  it('recovers lost prepare acknowledgement by the same operation and conflicts on changed payload/actor', async () => {
    const h = harness(),
      command = h.command();
    h.loseAck();
    await expect(h.prepare(command)).rejects.toMatchObject({
      response: {
        acknowledgement: 'unknown',
        operationId: command.operationId,
      },
    });
    const recovered = await h.lookup({ operationId: command.operationId });
    expect(await h.prepare(command)).toEqual(recovered);
    await expect(
      h.prepare({
        ...command,
        operatorInput: { ...command.operatorInput, nextAction: 'Changed' },
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.prepare(command, { ...h.actor, id: randomUUID() }),
    ).rejects.toThrow(ConflictException);
    expect(h.rows).toHaveLength(1);
  });
  it('rejects incomplete native waiting context before INSERT and permits complete native forms', async () => {
    const h = harness(),
      command = h.command();
    await expect(
      h.prepare({
        ...command,
        operatorInput: { ...command.operatorInput, waitingPartyType: 'customer' },
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'EMAIL_ACTION_INELIGIBLE',
        issues: [
          {
            field: 'operatorInput.waitingReason',
            code: 'WAITING_CONTEXT_INCOMPLETE',
          },
        ],
      },
    });
    expect(h.tx.emailExtractionAction.create).not.toHaveBeenCalled();
    expect(h.rows).toHaveLength(0);
    for (const waiting of [
      { waitingReason: 'Customer response required' },
      { waitingPartyType: 'customer', waitingPartyName: 'Jane Buyer' },
    ]) {
      const complete = harness(),
        completeCommand = complete.command();
      expect(
        await complete.prepare({
          ...completeCommand,
          operatorInput: { ...completeCommand.operatorInput, ...waiting },
        }),
      ).toMatchObject({
        eligibility: { eligible: true },
        prepared: { effects: { task: { status: 'waiting' } } },
      });
    }
  });
  it('conflicts on an operation reused for another readable source only after current requested-source access', async () => {
    const h = harness(),
      command = h.command();
    await h.prepare(command);
    const threadId = randomUUID(),
      messageId = randomUUID(),
      otherCommand = { ...command, reviewId: randomUUID() };
    h.reviews.fenceActionSource.mockImplementationOnce(async () => {
      throw new NotFoundException('Retained review belongs to another source');
    });
    await expect(
      h.service.prepare(threadId, messageId, h.actor, otherCommand),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'EMAIL_ACTION_OPERATION_REUSED' },
    });
    expect(h.reviews.fenceActionLookup).toHaveBeenCalledWith(
      h.tx,
      threadId,
      messageId,
      h.actor,
    );
    expect(h.reviews.fenceActionSource).toHaveBeenCalledTimes(1);
    h.reviews.fenceActionLookup.mockRejectedValueOnce(
      new ForbiddenException('Current mailbox access denied'),
    );
    await expect(
      h.service.prepare(threadId, messageId, h.actor, otherCommand),
    ).rejects.toThrow(ForbiddenException);
    expect(h.rows).toHaveLength(1);
    expect(h.tx.emailExtractionAction.create).toHaveBeenCalledTimes(1);
  });
  it.each(['unreviewed', 'rejected'])(
    'does not prepare a %s mention',
    async (disposition) => {
      const h = harness();
      h.frame.state.items[0].disposition = disposition;
      await expect(h.prepare(h.command())).rejects.toThrow();
      expect(h.rows).toHaveLength(0);
    },
  );
  it.each(['unresolved', 'proposal'])(
    'does not prepare %s product choices',
    async (kind) => {
      const h = harness();
      h.frame.state.items[0].productChoice = { kind, proposalId: randomUUID() };
      await expect(h.prepare(h.command())).rejects.toThrow();
      expect(h.rows).toHaveLength(0);
    },
  );
  it('rejects wrong original membership, item revision and lossy native quantity', async () => {
    const h = harness(),
      command = h.command();
    await expect(
      h.prepare({
        ...command,
        items: [{ originalItemId: randomUUID(), expectedRevision: 1 }],
      }),
    ).rejects.toThrow();
    await expect(
      h.prepare({
        ...command,
        items: [{ originalItemId: h.ids.item, expectedRevision: 0 }],
      }),
    ).rejects.toThrow();
    h.frame.state.items[0].facts.quantity = '99999999999999.1234';
    await expect(h.prepare(command)).rejects.toThrow();
    expect(h.rows).toHaveLength(0);
  });
  it('reads expired and old generation preparations without creating a replacement', async () => {
    const h = harness(),
      command = h.command();
    await h.prepare(command);
    h.frame.job.generation = 2;
    expect(await h.lookup({ operationId: command.operationId })).toMatchObject({
      status: 'prepared',
      eligibility: { eligible: false },
    });
    h.advance();
    expect(await h.lookup({ operationId: command.operationId })).toMatchObject({
      eligibility: { eligible: false, reason: 'expired' },
    });
    expect(h.rows).toHaveLength(1);
  });
  it('does not disclose hidden CRM payload, IDs or counts on recovery', async () => {
    const h = harness(),
      command = h.command();
    await h.prepare(command);
    h.hide();
    expect(await h.lookup({ operationId: command.operationId })).toEqual({
      schemaVersion: 1,
      status: 'withheld',
      reason: 'current_action_access_required',
    });
  });
  it('absent lookup is read only and does not declare rollback', async () => {
    const h = harness();
    expect(await h.lookup({ operationId: randomUUID() })).toEqual({
      schemaVersion: 1,
      status: 'not_observed',
      acknowledgement: 'unknown',
    });
    expect(h.rows).toHaveLength(0);
    expect(h.reviews.fenceActionLookup).toHaveBeenCalledTimes(1);
  });
});

describe('U2 R2 durable operation regressions', () => {
  const confirmRequest = (p: any, operationId = randomUUID()) => ({ actionId: p.actionId, preparedHash: p.preparedHash, operationId, confirmed: true });
  it('U2 R2 exact uppercase confirm UUID replays the existing result once', async () => {
    const h = harness(), command = h.canonicalCommand(), p: any = await h.prepare(command);
    const request = confirmRequest(p, randomUUID().toUpperCase());
    const applied = await h.confirm(request);
    expect(await h.confirm(request)).toEqual(applied);
    expect(await h.confirm({ ...request, operationId: request.operationId.toLowerCase() })).toEqual(applied);
    await expect(h.confirm({ ...request, preparedHash: 'f'.repeat(64) })).rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_PREPARED_HASH_CHANGED' } });
    await expect(h.confirm(request, { ...h.actor, id: randomUUID() })).rejects.toMatchObject({ status: 404 });
    const other: any = await h.prepare({ ...command, operationId: randomUUID() });
    await expect(h.confirm(confirmRequest(other, request.operationId))).rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    expect(h.products.createProductInTransaction).toHaveBeenCalledTimes(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
  });
  it('U2 R2 confirm cannot consume another preparation UUID', async () => {
    const h = harness(), command = h.canonicalCommand(), first: any = await h.prepare(command);
    const second: any = await h.prepare({ ...command, operationId: randomUUID() });
    await expect(h.confirm(confirmRequest(first, first.operationId))).rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    await expect(h.confirm(confirmRequest(first, second.operationId))).rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    expect(h.products.createProductInTransaction).not.toHaveBeenCalled();
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
  });
  it('U2 R2 prepare cannot reuse an already committed confirmation UUID', async () => {
    const h = harness(), command = h.canonicalCommand(), first: any = await h.prepare(command), request = confirmRequest(first);
    await h.confirm(request);
    await expect(h.prepare({ ...command, operationId: request.operationId })).rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    expect(h.rows).toHaveLength(1);
    expect(h.products.createProductInTransaction).toHaveBeenCalledTimes(1);
  });
  it('U2 R2 checks requested-source authority before exposing operation conflict', async () => {
    const h = harness(), command = h.canonicalCommand(), first: any = await h.prepare(command);
    h.reviews.fenceActionSource.mockRejectedValueOnce(new ForbiddenException('Requested source denied'));
    await expect(h.confirm(confirmRequest(first, first.operationId))).rejects.toMatchObject({ status: 403 });
    const request = confirmRequest(first);
    await h.confirm(request);
    h.reviews.fenceActionLookup.mockRejectedValueOnce(new ForbiddenException('Requested source denied'));
    await expect(h.prepare({ ...command, operationId: request.operationId })).rejects.toMatchObject({ status: 403 });
    expect(h.products.createProductInTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('U2 R3 persisted U1 preparation compatibility', () => {
  it('U2 R3 recovers the exact U1 uppercase request without rewriting hashes or relaxing payload/source/actor/access', async () => {
    const h = harness(), command = h.command();
    const legacyCommand = { ...command, operationId: command.operationId.toUpperCase() };
    const raw = { ...legacyCommand, operatorInput: { ...legacyCommand.operatorInput, nextAction: ` ${legacyCommand.operatorInput.nextAction} ` } };
    const expected = await h.prepare(command);
    h.rows[0].prepareRequestHash = createHash('sha256').update(canonicalReviewJson({
      threadId: h.ids.thread, messageId: h.ids.message, command: legacyCommand,
    })).digest('hex');
    const original = structuredClone(h.rows[0]);
    expect(await h.prepare(raw)).toEqual(expected);
    expect(await h.lookup({ operationId: legacyCommand.operationId })).toEqual(expected);
    await expect(h.prepare({ ...raw, operatorInput: { ...raw.operatorInput, nextAction: 'Changed payload' } }))
      .rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    await expect(h.service.prepare(randomUUID(), h.ids.message, h.actor, raw))
      .rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    await expect(h.prepare(raw, { ...h.actor, id: randomUUID() }))
      .rejects.toMatchObject({ response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } });
    h.reviews.fenceActionSource.mockRejectedValueOnce(new ForbiddenException('Current access denied'));
    await expect(h.prepare(raw)).rejects.toMatchObject({ status: 403 });
    expect(h.rows).toEqual([original]);
    expect(h.products.createProductInTransaction).not.toHaveBeenCalled();
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
  });
});
