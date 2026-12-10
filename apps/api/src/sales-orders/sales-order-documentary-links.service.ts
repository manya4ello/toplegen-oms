import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  isHumanPrincipal,
  type AuthUser,
  type PermissionCode,
} from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import type { QuotationRevision } from '../quotations/quotations.types';
import { AuditService } from '../users/audit.service';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const quoteToken = /(?<![\p{L}\p{N}_-])QT-\d{4}-\d{4,8}(?![\p{L}\p{N}_-])/giu;
const readPermissions = ['sales_order.read', 'rfq.read'] as const;
const writePermissions = [
  ...readPermissions,
  'sales_order.manage',
  'rfq.write',
] as const;
const maxCandidates = 10;
const candidateSelect = {
  id: true,
  rfqNo: true,
  requesterCompanyId: true,
} as const;
const quotationSelect = {
  id: true,
  quotationNo: true,
  linkedRfqId: true,
  linkedRfqNo: true,
  requesterCompanyId: true,
  acceptedRevisionJson: true,
  revisionsJson: true,
  currentRevisionNo: true,
} as const;

type Db = PrismaService | Prisma.TransactionClient;
type CandidateRfq = {
  id: string;
  rfqNo: string;
  requesterCompanyId: string | null;
};
type Quote = Prisma.SalesQuotationGetPayload<{
  select: typeof quotationSelect;
}>;
type LinkChoice = { rfqId: string | null; quotationId: string | null };
type LinkCommand = LinkChoice & { expectedRevision: number; reason: string };
type MatchLine = {
  productId?: string | null;
  quantity: number | Prisma.Decimal | null;
  uom?: string | null;
  uomCode?: string | null;
};
export type DocumentaryLinkCandidate = {
  rfqId?: string;
  rfqNo?: string;
  quotationId?: string;
  quotationNo?: string;
  evidence: 'quotation_reference' | 'customer_and_lines';
  eligible: boolean;
  unavailable?: 'quotation_without_rfq';
};

export function quotationNumbers(text: string): string[] {
  return [
    ...new Set(
      Array.from(text.matchAll(quoteToken), ([value]) => value.toUpperCase()),
    ),
  ];
}

function requiredId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value))
    throw new BadRequestException('A document ID must be a UUID');
  return value.toLowerCase();
}

function lineFingerprint(lines: MatchLine[]): string | null {
  if (
    !lines.length ||
    lines.some((line) => line.quantity === null || !line.productId || !(line.uom ?? line.uomCode)?.trim())
  )
    return null;
  return lines
    .map((line) =>
      JSON.stringify([
        line.productId,
        new Prisma.Decimal(line.quantity!).toString(),
        (line.uom ?? line.uomCode)!.trim().toLowerCase(),
      ]),
    )
    .sort()
    .join('\n');
}

function quoteMatchesRfq(quote: Quote, rfq: CandidateRfq): boolean {
  return quote.linkedRfqId
    ? quote.linkedRfqId === rfq.id
    : quote.linkedRfqNo === rfq.rfqNo;
}

function quoteBuyer(quote: Quote): string | null {
  const accepted = quote.acceptedRevisionJson as {
    revision?: QuotationRevision;
  } | null;
  const revisions = Array.isArray(quote.revisionsJson)
    ? (quote.revisionsJson as unknown as QuotationRevision[])
    : [];
  const revision =
    accepted?.revision ??
    revisions.find((item) => item.revisionNo === quote.currentRevisionNo);
  return (
    revision?.participants?.buyerPayer?.companyId ?? quote.requesterCompanyId
  );
}

function parseCommand(value: unknown): LinkCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Documentary link command must be an object');
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) =>
        !['expectedRevision', 'rfqId', 'quotationId', 'reason'].includes(key),
    ) ||
    typeof input.expectedRevision !== 'number' ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    !Object.hasOwn(input, 'rfqId') ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.trim().length > 500
  ) {
    throw new BadRequestException(
      'Provide the visible revision, RFQ or null, and a reason up to 500 characters',
    );
  }
  const rfqId = input.rfqId === null ? null : requiredId(input.rfqId);
  const quotationId =
    input.quotationId == null ? null : requiredId(input.quotationId);
  if (quotationId && !rfqId)
    throw new BadRequestException('A quotation requires its RFQ');
  return {
    expectedRevision: input.expectedRevision,
    rfqId,
    quotationId,
    reason: input.reason.trim(),
  };
}

@Injectable()
export class SalesOrderDocumentaryLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantContextService,
    private readonly audit: AuditService,
  ) {}

  invalidateAudit() {
    this.audit.invalidateCache();
  }

  private authorize(actor: AuthUser, permissions: readonly PermissionCode[]) {
    if (
      actor.tenantId !== this.tenant.getTenantId() ||
      !isHumanPrincipal(actor.principalType) ||
      actor.portalCompanyId ||
      actor.portalRole ||
      permissions.some((permission) => !actor.permissions.includes(permission))
    ) {
      throw new ForbiddenException(
        'Documentary order links require staff access to the related records',
      );
    }
    if (!this.prisma.connectionEnabled)
      throw new ServiceUnavailableException(
        'Documentary order links require PostgreSQL',
      );
  }

  private canRead(actor: AuthUser, permissions: readonly PermissionCode[]) {
    return (
      this.prisma.connectionEnabled &&
      actor.tenantId === this.tenant.getTenantId() &&
      isHumanPrincipal(actor.principalType) &&
      !actor.portalCompanyId &&
      !actor.portalRole &&
      permissions.every((permission) => actor.permissions.includes(permission))
    );
  }

  authorizeSelection(actor: AuthUser, quotationId?: string | null) {
    this.authorize(
      actor,
      quotationId
        ? [...writePermissions, 'quotation.read', 'quotation.manage']
        : writePermissions,
    );
  }

  private async visibleBuyer(db: Db, actor: AuthUser, id: string | null) {
    return (
      !!id &&
      !!(await db.crmCompany.findFirst({
        where: {
          tenantId: actor.tenantId,
          id,
          ...companyVisibilityWhere(actor),
        },
        select: { id: true },
      }))
    );
  }

  private async readableTargets(
    db: Db,
    actor: AuthUser,
    rfqIds: Array<string | null>,
    quotationIds: Array<string | null>,
  ) {
    const tenantId = actor.tenantId;
    const unique = (ids: Array<string | null>) => [
      ...new Set(ids.filter((id): id is string => id !== null)),
    ];
    const scoped = companyVisibilityWhere(actor);
    const [rfqs, quotations] = await Promise.all([
      db.salesRfq.findMany({
        where: { tenantId, id: { in: unique(rfqIds) } },
        select: candidateSelect,
      }),
      actor.permissions.includes('quotation.read')
        ? db.salesQuotation.findMany({
            where: { tenantId, id: { in: unique(quotationIds) } },
            select: quotationSelect,
          })
        : [],
    ]);
    const companies = unique([
      ...rfqs.map((rfq) => rfq.requesterCompanyId),
      ...quotations.flatMap((quote) => [
        quote.requesterCompanyId,
        quoteBuyer(quote),
      ]),
    ]);
    const companySet = new Set(
      (
        await db.crmCompany.findMany({
          where: { tenantId, id: { in: companies }, ...scoped },
          select: { id: true },
        })
      ).map((company) => company.id),
    );
    const visible = (companyId: string | null) =>
      companyId ? companySet.has(companyId) : !scoped.managerUserId;
    return {
      rfqs: new Map(
        rfqs
          .filter((rfq) => visible(rfq.requesterCompanyId))
          .map((rfq) => [rfq.id, rfq]),
      ),
      quotations: new Map(
        quotations
          .filter(
            (quote) =>
              visible(quote.requesterCompanyId) && visible(quoteBuyer(quote)),
          )
          .map((quote) => [quote.id, quote]),
      ),
    };
  }

  private rfqForQuote(db: Db, tenantId: string, quote: Quote) {
    if (!quote.linkedRfqId && !quote.linkedRfqNo) return null;
    return db.salesRfq.findFirst({
      where: {
        tenantId,
        ...(quote.linkedRfqId
          ? { id: quote.linkedRfqId }
          : { rfqNo: quote.linkedRfqNo! }),
      },
      select: candidateSelect,
    });
  }

  async suggest(
    actor: AuthUser,
    customerId: string | null,
    lines: MatchLine[],
    references: string[],
    db: Db = this.prisma,
  ): Promise<DocumentaryLinkCandidate[]> {
    if (!this.canRead(actor, readPermissions)) return [];
    const tenantId = actor.tenantId;
    if (customerId && !(await this.visibleBuyer(db, actor, customerId)))
      return [];
    const directCandidates: DocumentaryLinkCandidate[] = [];
    if (references.length && actor.permissions.includes('quotation.read')) {
      const matchingQuotes = await db.salesQuotation.findMany({
        where: {
          tenantId,
          quotationNo: {
            in: references.slice(0, maxCandidates),
            mode: 'insensitive',
          },
        },
        select: quotationSelect,
        orderBy: { quotationNo: 'asc' },
        take: maxCandidates,
      });
      const possibleSources = await Promise.all(
        matchingQuotes.map(async (quote) => ({
          quote,
          rfq: await this.rfqForQuote(db, tenantId, quote),
        })),
      );
      const access = await this.readableTargets(
        db,
        actor,
        possibleSources.map((source) => source.rfq?.id ?? null),
        matchingQuotes.map((quote) => quote.id),
      );
      for (const source of possibleSources) {
        const quote = access.quotations.get(source.quote.id);
        const rfq = source.rfq ? access.rfqs.get(source.rfq.id) : undefined;
        if (!quote || (customerId && quoteBuyer(quote) !== customerId))
          continue;
        if (source.rfq && (!rfq || !quoteMatchesRfq(quote, rfq))) continue;
        if (!rfq && (quote.linkedRfqId || quote.linkedRfqNo)) continue;
        directCandidates.push({
          ...(rfq
            ? { rfqId: rfq.id, rfqNo: rfq.rfqNo }
            : { unavailable: 'quotation_without_rfq' }),
          quotationId: quote.id,
          quotationNo: quote.quotationNo,
          evidence: 'quotation_reference',
          eligible: !!rfq && !!customerId,
        });
      }
    }
    if (directCandidates.some((candidate) => candidate.rfqId) || !customerId)
      return directCandidates;

    const fingerprint = lineFingerprint(lines);
    if (!fingerprint) return directCandidates;
    const possible = await db.salesRfq.findMany({
      where: {
        tenantId,
        requesterCompanyId: customerId,
        AND: lines.map((line) => ({
          lines: {
            some: {
              productId: line.productId!,
              quantity: line.quantity,
              uomCode: {
                equals: (line.uom ?? line.uomCode)!.trim(),
                mode: 'insensitive',
              },
            },
          },
        })),
      },
      select: {
        ...candidateSelect,
        lines: { select: { productId: true, quantity: true, uomCode: true } },
      },
      orderBy: { rfqNo: 'asc' },
    });
    const matchingLines = possible
      .filter((rfq) => lineFingerprint(rfq.lines) === fingerprint)
      .map(
        (rfq): DocumentaryLinkCandidate => ({
          rfqId: rfq.id,
          rfqNo: rfq.rfqNo,
          evidence: 'customer_and_lines',
          eligible: true,
        }),
      );
    return [...directCandidates, ...matchingLines].slice(0, maxCandidates);
  }

  async getOrder(orderId: string, actor: AuthUser) {
    this.authorize(actor, readPermissions);
    orderId = requiredId(orderId);
    const tenantId = actor.tenantId;
    const order = await this.prisma.salesOrder.findFirst({
      where: { tenantId, id: orderId },
      select: { id: true, companyId: true },
    });
    if (
      !order ||
      (order.companyId &&
        !(await this.visibleBuyer(this.prisma, actor, order.companyId)))
    )
      throw new NotFoundException('Sales order not found');
    const link = await this.prisma.salesOrderDocumentaryLink.findFirst({
      where: { tenantId, salesOrderId: order.id },
      include: {
        changes: {
          orderBy: { revision: 'desc' },
          take: 30,
          select: {
            revision: true,
            rfqId: true,
            previousRfqId: true,
            quotationId: true,
            previousQuoteId: true,
            actorUserId: true,
            reason: true,
            createdAt: true,
          },
        },
      },
    });
    const changes = link?.changes ?? [];
    const access = await this.readableTargets(
      this.prisma,
      actor,
      [
        link?.rfqId ?? null,
        ...changes.flatMap((change) => [change.rfqId, change.previousRfqId]),
      ],
      [
        link?.quotationId ?? null,
        ...changes.flatMap((change) => [
          change.quotationId,
          change.previousQuoteId,
        ]),
      ],
    );
    const rfq = link?.rfqId ? access.rfqs.get(link.rfqId) : undefined;
    const selectedQuote = link?.quotationId
      ? access.quotations.get(link.quotationId)
      : undefined;
    const quotation =
      rfq && selectedQuote && quoteMatchesRfq(selectedQuote, rfq)
        ? selectedQuote
        : undefined;
    const currentVisible =
      (!link?.rfqId || !!rfq) && (!link?.quotationId || !!quotation);
    const canEdit =
      currentVisible &&
      writePermissions.every((permission) =>
        actor.permissions.includes(permission),
      ) &&
      (!link?.quotationId || actor.permissions.includes('quotation.manage'));
    const history = changes.filter(
      (change) =>
        (!change.rfqId || access.rfqs.has(change.rfqId)) &&
        (!change.previousRfqId || access.rfqs.has(change.previousRfqId)) &&
        (!change.quotationId || access.quotations.has(change.quotationId)) &&
        (!change.previousQuoteId ||
          access.quotations.has(change.previousQuoteId)),
    );
    const people = history.length
      ? await this.prisma.authUser.findMany({
          where: {
            tenantId,
            id: {
              in: [...new Set(history.map((change) => change.actorUserId))],
            },
          },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(
      people.map((person) => [person.id, person.displayName]),
    );
    return {
      revision: currentVisible ? (link?.revision ?? 0) : 0,
      rfq: rfq ? { id: rfq.id, rfqNo: rfq.rfqNo } : null,
      quotation: quotation
        ? { id: quotation.id, quotationNo: quotation.quotationNo }
        : null,
      canEdit,
      customerBound: !!order.companyId,
      history: history.map(({ actorUserId, ...change }) => ({
        ...change,
        actorName: names.get(actorUserId) ?? null,
      })),
    };
  }

  async getRelatedOrders(
    kind: 'rfq' | 'quotation',
    id: string,
    actor: AuthUser,
  ) {
    this.authorize(
      actor,
      kind === 'rfq' ? readPermissions : [...readPermissions, 'quotation.read'],
    );
    id = requiredId(id);
    const tenantId = actor.tenantId;
    const links = await this.prisma.salesOrderDocumentaryLink.findMany({
      where: {
        tenantId,
        ...(kind === 'rfq' ? { rfqId: id } : { quotationId: id }),
        salesOrder: { company: { is: companyVisibilityWhere(actor) } },
      },
      orderBy: { salesOrder: { orderNo: 'desc' } },
      select: {
        rfqId: true,
        quotationId: true,
        salesOrder: { select: { id: true, orderNo: true, status: true } },
      },
    });
    const access = await this.readableTargets(
      this.prisma,
      actor,
      [kind === 'rfq' ? id : null, ...links.map((link) => link.rfqId)],
      [
        kind === 'quotation' ? id : null,
        ...links.map((link) => link.quotationId),
      ],
    );
    if (!(kind === 'rfq' ? access.rfqs : access.quotations).has(id))
      throw new NotFoundException('Source document not found');
    return {
      items: links
        .filter((link) => {
          const rfq = link.rfqId ? access.rfqs.get(link.rfqId) : undefined;
          const quote = link.quotationId
            ? access.quotations.get(link.quotationId)
            : undefined;
          return (
            !!rfq &&
            (!link.quotationId || (!!quote && quoteMatchesRfq(quote, rfq)))
          );
        })
        .map((link) => link.salesOrder),
    };
  }

  async candidatesForOrder(orderId: string, query: string, actor: AuthUser) {
    this.authorize(actor, readPermissions);
    orderId = requiredId(orderId);
    if (typeof query !== 'string' || query.length > 100)
      throw new BadRequestException('Provide one document number');
    const reference = query.trim();
    if (!reference) return [];
    const tenantId = actor.tenantId;
    const order = await this.prisma.salesOrder.findFirst({
      where: { tenantId, id: orderId },
      select: { companyId: true },
    });
    if (
      !order ||
      (order.companyId &&
        !(await this.visibleBuyer(this.prisma, actor, order.companyId)))
    )
      throw new NotFoundException('Sales order not found');
    const numbers = quotationNumbers(reference);
    if (numbers.length)
      return this.suggest(actor, order.companyId, [], numbers);
    if (!order.companyId) return [];
    const rfqs = await this.prisma.salesRfq.findMany({
      where: {
        tenantId,
        requesterCompanyId: order.companyId,
        rfqNo: { equals: reference, mode: 'insensitive' },
      },
      select: candidateSelect,
      take: maxCandidates,
    });
    return rfqs.map((rfq) => ({
      rfqId: rfq.id,
      rfqNo: rfq.rfqNo,
      evidence: 'rfq_reference',
      eligible: true,
    }));
  }

  async update(
    orderId: string,
    raw: unknown,
    key: string | undefined,
    actor: AuthUser,
  ) {
    this.authorize(actor, writePermissions);
    orderId = requiredId(orderId);
    const command = parseCommand(raw);
    const operationKey = key?.trim();
    if (
      !operationKey ||
      operationKey.length > 160 ||
      /[\x00-\x1f]/.test(operationKey)
    )
      throw new BadRequestException('A valid Idempotency-Key is required');
    await this.prisma.$transaction((tx) =>
      this.record(tx, orderId, command, operationKey, actor),
    );
    this.invalidateAudit();
    return this.getOrder(orderId, actor);
  }

  async record(
    tx: Prisma.TransactionClient,
    orderId: string,
    command: LinkCommand,
    operationKey: string,
    actor: AuthUser,
    revalidate?: () => Promise<void>,
  ) {
    this.authorize(actor, writePermissions);
    const tenantId = actor.tenantId;
    const order = (
      await tx.$queryRaw<
        Array<{
          id: string;
          orderNo: string;
          companyId: string | null;
          origin: string;
          linkedQuotationId: string | null;
          linkedRfqNo: string;
        }>
      >`
      SELECT id, "orderNo", "companyId", origin, "linkedQuotationId", "linkedRfqNo" FROM sales_orders
      WHERE "tenantId" = ${tenantId} AND id = ${orderId}::uuid FOR UPDATE
    `
    )[0];
    if (
      !order ||
      (order.companyId &&
        !(await this.visibleBuyer(tx, actor, order.companyId)))
    )
      throw new NotFoundException('Sales order not found');
    const current = await tx.salesOrderDocumentaryLink.findFirst({
      where: { tenantId, salesOrderId: orderId },
    });
    if (current?.quotationId || command.quotationId)
      this.authorize(actor, ['quotation.read', 'quotation.manage']);
    if (current?.rfqId) {
      const access = await this.readableTargets(
        tx,
        actor,
        [current.rfqId],
        [current.quotationId],
      );
      if (
        !access.rfqs.has(current.rfqId) ||
        (current.quotationId && !access.quotations.has(current.quotationId))
      ) {
        throw new NotFoundException('Source document not found');
      }
    }

    const operationKeyHash = createHash('sha256')
      .update(operationKey)
      .digest('hex');
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ actorId: actor.id, ...command }))
      .digest('hex');
    const replay = await tx.salesOrderDocumentaryLinkChange.findFirst({
      where: { tenantId, salesOrderId: orderId, operationKeyHash },
    });
    if (replay) {
      const affectedRfqs = [replay.rfqId, replay.previousRfqId];
      const affectedQuotes = [replay.quotationId, replay.previousQuoteId];
      const readable = await this.readableTargets(
        tx,
        actor,
        affectedRfqs,
        affectedQuotes,
      );
      if (
        affectedRfqs.some((id) => id && !readable.rfqs.has(id)) ||
        affectedQuotes.some((id) => id && !readable.quotations.has(id))
      )
        throw new NotFoundException('Source document not found');
      if (requestHash !== replay.requestHash)
        throw new ConflictException(
          'This Idempotency-Key was used for another link decision',
        );
      return;
    }
    if ((current?.revision ?? 0) !== command.expectedRevision)
      throw new ConflictException(
        'Documentary link changed; reload it before saving',
      );
    if (
      (current?.rfqId ?? null) === command.rfqId &&
      (current?.quotationId ?? null) === command.quotationId
    )
      throw new ConflictException({
        code: 'DOCUMENTARY_LINK_UNCHANGED',
        message:
          'The sales order already has the requested documentary link state.',
      });
    if (command.rfqId) await this.assertAttach(tx, order, command, actor);
    await revalidate?.();

    const revision = command.expectedRevision + 1;
    const state = {
      rfqId: command.rfqId,
      quotationId: command.quotationId,
      revision,
    };
    if (current)
      await tx.salesOrderDocumentaryLink.updateMany({
        where: { tenantId, salesOrderId: orderId },
        data: state,
      });
    else
      await tx.salesOrderDocumentaryLink.create({
        data: { tenantId, salesOrderId: orderId, ...state },
      });
    await tx.salesOrderDocumentaryLinkChange.create({
      data: {
        tenantId,
        salesOrderId: orderId,
        ...state,
        operationKeyHash,
        requestHash,
        actorUserId: actor.id,
        reason: command.reason,
        previousRfqId: current?.rfqId ?? null,
        previousQuoteId: current?.quotationId ?? null,
      },
    });
    await this.audit.recordEventDurably(
      {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: !command.rfqId
          ? 'sales_order.documentary_link_detached'
          : current?.rfqId
            ? 'sales_order.documentary_link_replaced'
            : 'sales_order.documentary_link_attached',
        entityType: 'sales_order',
        entityId: orderId,
        entityLabel: order.orderNo,
        detail: {
          ...state,
          previousRfqId: current?.rfqId ?? null,
          previousQuotationId: current?.quotationId ?? null,
        },
      },
      randomUUID(),
      tx,
    );
  }

  private async assertAttach(
    tx: Prisma.TransactionClient,
    order: {
      companyId: string | null;
      origin: string;
      linkedQuotationId: string | null;
      linkedRfqNo: string;
    },
    command: LinkChoice,
    actor: AuthUser,
  ) {
    if (!order.companyId)
      throw new ConflictException(
        'Bind the customer to a verified company before attaching the order',
      );
    const tenantId = actor.tenantId;
    const nativeQuotationId = ['quotation', 'legacy'].includes(order.origin)
      ? order.linkedQuotationId
      : null;
    const quotationId = command.quotationId ?? nativeQuotationId;
    if (quotationId)
      await tx.$queryRaw`
      SELECT id FROM sales_quotations WHERE "tenantId" = ${tenantId} AND id = ${quotationId}::uuid FOR SHARE
    `;
    await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId" = ${tenantId} AND id = ${command.rfqId}::uuid FOR SHARE`;
    const rfq = await tx.salesRfq.findFirst({
      where: { tenantId, id: command.rfqId! },
      select: candidateSelect,
    });
    const access = await this.readableTargets(
      tx,
      actor,
      [command.rfqId],
      [quotationId],
    );
    if (!rfq || !access.rfqs.has(rfq.id))
      throw new NotFoundException('RFQ not found');
    if (
      nativeQuotationId &&
      (quotationId !== nativeQuotationId ||
        (order.linkedRfqNo && rfq.rfqNo !== order.linkedRfqNo))
    ) {
      throw new ConflictException(
        'The documentary link conflicts with the original quotation conversion',
      );
    }
    if (quotationId) {
      const quote = access.quotations.get(quotationId);
      if (!quote) throw new NotFoundException('Quotation not found');
      if (
        quoteBuyer(quote) !== order.companyId ||
        (quote.linkedRfqId
          ? quote.linkedRfqId !== rfq.id
          : quote.linkedRfqNo !== rfq.rfqNo)
      ) {
        throw new ConflictException(
          'Quotation, RFQ and sales order do not refer to the same source and customer',
        );
      }
    } else if (rfq.requesterCompanyId !== order.companyId) {
      throw new ConflictException(
        'RFQ and sales order must have the same verified customer',
      );
    }
  }
}
