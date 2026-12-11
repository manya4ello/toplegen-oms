import { effectivePromisedDate } from '../sales-orders/sales-order-promise';
import { noIdempotencyEffect } from '../common/idempotency-retention';
import type { PortalRevisionRef } from './portal-quotation-access';
import { portalQuotationRevision, portalQuotationCanAct } from './portal-quotation-access';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import { isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { normalizeRfqLines } from '../rfqs/rfq-line-defaults';
import { QuotationsService } from '../quotations/quotations.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { livePortalRfqWhere } from '../rfqs/rfq-portal-access';
import { DocumentArtifactService } from '../documents/document-artifact.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import type { PortalPrincipal } from './portal-auth.service';
import { PortalAuthService } from './portal-auth.service';
import { hashPassword, verifyPassword } from '../auth/auth.seed';
import { CaptureService } from '../capture/capture.service';
import { portalQuotationTotals } from './portal-quotation-totals';
import type { CaptureActor, CaptureRecordItem } from '../capture/capture.types';
import { assertNewPassword } from '../auth/password-policy';
import { lockActivePortalMembership } from './portal-user-fence';

export interface PortalShipmentContentLine {
  productName: string;
  sku: string;
  quantity: number;
  uom: string;
}

type PortalShipmentEventTone = 'neutral' | 'info' | 'success' | 'attention';

export type PipelineStepState = 'done' | 'active' | 'pending' | 'overdue';

export interface PortalOrderPipelineStep {
  key:
    | 'confirmed'
    | 'sourcing'
    | 'production'
    | 'shipped'
    | 'delivered'
    | 'paid';
  label: string;
  state: PipelineStepState;
  /** Free-form short note: ETA, date, or "overdue Nd". Frontend renders verbatim. */
  hint: string | null;
}

interface ShipmentLite {
  status: string;
  etaDate: string | null;
}

export function computeOrderPipeline(
  orderStatus: string,
  shipments: ShipmentLite[],
  isPaid = false,
): PortalOrderPipelineStep[] {
  const cancelled = orderStatus === 'cancelled';
  const hasInTransit = shipments.some((s) =>
    [
      'dispatched',
      'in_transit',
      'in_customs',
      'delivered_to_customer',
    ].includes(s.status),
  );
  const allDelivered =
    shipments.length > 0 &&
    shipments.every((s) => s.status === 'delivered_to_customer');
  const anyDispatched = shipments.some((s) =>
    [
      'dispatched',
      'in_transit',
      'in_customs',
      'delivered_to_customer',
    ].includes(s.status),
  );

  const confirmed: PortalOrderPipelineStep = {
    key: 'confirmed',
    label: 'Confirmed',
    state: cancelled ? 'pending' : 'done',
    hint: null,
  };
  const sourcing: PortalOrderPipelineStep = {
    key: 'sourcing',
    label: 'Sourcing',
    state: cancelled
      ? 'pending'
      : ['draft', 'pending'].includes(orderStatus)
        ? 'active'
        : 'done',
    hint: null,
  };
  const production: PortalOrderPipelineStep = {
    key: 'production',
    label: 'In production',
    state: cancelled
      ? 'pending'
      : anyDispatched
        ? 'done'
        : ['in_progress', 'production', 'sourced'].includes(orderStatus)
          ? 'active'
          : 'pending',
    hint: null,
  };
  const shippedStep: PortalOrderPipelineStep = {
    key: 'shipped',
    label: 'Shipped',
    state: cancelled
      ? 'pending'
      : allDelivered
        ? 'done'
        : hasInTransit
          ? 'active'
          : 'pending',
    hint: null,
  };
  const earliestEta = shipments
    .map((s) => s.etaDate)
    .filter((e): e is string => Boolean(e))
    .sort()
    .at(0);
  const delivered: PortalOrderPipelineStep = {
    key: 'delivered',
    label: 'Delivered',
    state: cancelled ? 'pending' : allDelivered ? 'done' : 'pending',
    hint: !allDelivered && earliestEta ? `ETA ${earliestEta}` : null,
  };
  const paid: PortalOrderPipelineStep = {
    key: 'paid',
    label: 'Paid',
    state: cancelled ? 'pending' : isPaid ? 'done' : 'pending',
    hint: null,
  };

  return [confirmed, sourcing, production, shippedStep, delivered, paid];
}

export interface PortalOverviewActionItem {
  id: string;
  entityType: 'quotation' | 'invoice' | 'rfq' | 'order' | 'trial';
  title: string;
  meta: string;
  tone: 'critical' | 'attention' | 'info';
  amount?: string;
  currencyCode?: string;
  cta: string;
  href: string;
}

export interface PortalOverviewActivityItem {
  icon: 'cube' | 'docs' | 'invoice' | 'doc' | 'box';
  tone: 'success' | 'info' | 'attention' | 'neutral';
  title: string;
  meta: string;
  at: string;
  messageKey?: 'settlement_recorded' | 'trial_issued';
}

export interface CreatePortalRfqLine {
  requestedText: string;
  quantity: number;
  uomCode: string;
}

export interface CreatePortalRfqInput {
  lines: CreatePortalRfqLine[];
  desiredDate?: string;
  notes?: string;
}

@Injectable()
export class PortalService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly portalAuth: PortalAuthService,
    @Inject(forwardRef(() => QuotationsService))
    private readonly quotationsService: QuotationsService,
    private readonly attachmentsService: AttachmentsService,
    private readonly tenantContext: TenantContextService,
    private readonly captureService: CaptureService,
    @Optional() private readonly documentArtifacts?: DocumentArtifactService,
  ) {}

  async getRfqUnits(principal: PortalPrincipal) {
    if (!principal.canPlaceOrders) throw new ForbiddenException('RFQ creation is unavailable');
    const units = await this.prismaService.refUnitOfMeasure.findMany({
      select: { code: true }, orderBy: { code: 'asc' },
    });
    return { units: units.map(unit => unit.code).filter(code => code.length <= 32) };
  }

  async getMe(p: PortalPrincipal) {
    // BUG-117: the portal top-bar must show the supplier (tenant) the customer
    // was invited by — its brand, not "Toplegen". `companyName` here is the
    // CUSTOMER's own company (per-membership), so resolve the active tenant's
    // name separately. Tenant.name is required, so this is the supplier brand;
    // there is no per-tenant logo asset yet, so the UI renders an initial mark.
    let activeTenantName = '';
    if (this.prismaService.connectionEnabled) {
      const tenant = await this.prismaService.tenant.findUnique({
        where: { id: p.activeTenantId },
        select: { name: true },
      });
      activeTenantName = tenant?.name ?? '';
    }
    return {
      portalUserId: p.portalUserId,
      email: p.email,
      name: p.name,
      companyId: p.companyId,
      companyName: p.companyName,
      canPlaceOrders: p.canPlaceOrders,
      lang: p.lang,
      activeTenantId: p.activeTenantId,
      activeTenantName,
      allTenantIds: p.allTenantIds,
      accountManager: await this.getAccountManager(p),
    };
  }

  async getAccountManager(p: PortalPrincipal) {
    const unavailable = { state: 'unavailable' as const, name: null, email: null, phone: null };
    if (!this.prismaService.connectionEnabled || !p.companyId) return unavailable;
    const company = await this.prismaService.crmCompany.findFirst({ where: { id: p.companyId, tenantId: p.activeTenantId }, select: { managerUserId: true } });
    if (!company?.managerUserId) return unavailable;
    const manager = await this.prismaService.authUser.findFirst({ where: { id: company.managerUserId, tenantId: p.activeTenantId, isActive: true, principalType: 'human' }, select: { displayName: true, email: true } });
    return manager ? { state: 'available' as const, name: manager.displayName, email: manager.email, phone: null } : unavailable;
  }

  async getMyRfq(id: string, p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) throw new NotFoundException('RFQ not found');
    const rfq = await this.prismaService.salesRfq.findFirst({ where: { id, ...livePortalRfqWhere(p.activeTenantId, p.companyId) },
      select: { id: true, rfqNo: true, status: true, receivedAt: true, targetResponseAt: true,
        lines: { orderBy: { lineNo: 'asc' }, select: { id: true, lineNo: true, requestedText: true, quantity: true, uomCode: true, requestedDueDate: true } } } });
    if (!rfq) throw new NotFoundException('RFQ not found');
    const quotations = (await this.portalQuotationRows(p)).filter(q => q.linkedRfqId === id).map(q => ({ id: q.id, quotationNo: q.quotationNo, status: q.status }));
    return { ...rfq, lines: rfq.lines.map(line => ({ ...line, quantity: line.quantity?.toString() ?? null })), quotations };
  }

  async getMyTrials(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) return { items: [] };
    const trials = await this.prismaService.trialCase.findMany({ where: { tenantId: p.activeTenantId, clientCompanyId: p.companyId },
      orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }], select: { id: true, caseNo: true, status: true, issuedAt: true, dueAt: true,
        items: { orderBy: { lineNo: 'asc' }, select: { id: true, productName: true, quantity: true, uomCode: true } } } });
    return { items: trials.map(trial => ({ ...trial, items: trial.items.map(item => ({ ...item, quantity: item.quantity.toString() })) })) };
  }

  async getMyOrders(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) {
      return { items: [] };
    }

    const orders = await this.prismaService.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId: p.activeTenantId, companyId: p.companyId },
      orderBy: { createdAt: 'desc' },
    });

    return {
      items: orders.map((o) => ({
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        totalAmount: o.totalAmount,
        currencyCode: o.currencyCode,
        promisedDate: effectivePromisedDate(o),
        balanceSummary: o.balanceSummary,
        nextAction: o.nextAction,
      })),
    };
  }

  async getMyOrder(id: string, p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) return null;

    const order = await this.prismaService.salesOrder.findFirst({
      where: { id, tenantId: p.activeTenantId, companyId: p.companyId },
    });

    if (!order) return null;

    const [shipments, linkedDocs, balanceEntry] = isHistoricalSalesOrder(order) ? [[], [], null] as [[], [], null] : await Promise.all([
      this.prismaService.logShipment.findMany({
        where: {
          tenantId: p.activeTenantId,
          OR: [
            { sourceSalesOrderId: order.id },
            { sourceSalesOrderId: null, linkedSalesOrderNo: order.orderNo },
          ],
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.docLinkedDocument.findMany({
        where: {
          tenantId: p.activeTenantId,
          entityId: order.id,
          documentType: {
            in: ['invoice', 'specification', 'quotation', 'packing_list'],
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.finBalanceEntry.findFirst({
        where: {
          tenantId: p.activeTenantId,
          companyId: p.companyId,
          sourceSalesOrderId: order.id,
          kind: 'receivable',
        },
      }),
    ]);

    // ── Lines (order.linesJson is an array of {requestedText, quantity, uom, unitPrice, lineTotal,…}) ──
    const rawLines = Array.isArray(order.linesJson)
      ? (order.linesJson as Array<Record<string, unknown>>)
      : [];
    const lines = rawLines.map((l, i) => ({
      lineNo: (l.lineNo as number | undefined) ?? i + 1,
      productName:
        (l.requestedText as string | undefined) ??
        (l.productName as string | undefined) ??
        '',
      sku:
        (l.sku as string | undefined) ??
        (l.productCode as string | undefined) ??
        '',
      quantity: (l.quantity as number | undefined) ?? 0,
      uom:
        (l.uom as string | undefined) ??
        (l.uomCode as string | undefined) ??
        '',
      unitPrice: (l.unitPrice as string | undefined) ?? '',
      lineTotal: (l.lineTotal as string | undefined) ?? '',
      status: (l.status as string | undefined) ?? '',
    }));

    // ── Pipeline computation (6 steps from order.status + shipments aggregate) ──
    const isPaid = balanceEntry ? balanceEntry.openAmount.isZero() : false;
    const pipeline = isHistoricalSalesOrder(order) ? [] : computeOrderPipeline(order.status, shipments, isPaid);

    const dueDate = balanceEntry?.dueDate || null;
    const due = dueDate ? new Date(dueDate) : null;
    const overdueDays =
      due &&
      !isNaN(due.getTime()) &&
      balanceEntry &&
      balanceEntry.openAmount.greaterThan(0)
        ? Math.max(
            0,
            Math.floor(
              (Date.now() - due.getTime()) / (24 * 60 * 60 * 1000),
            ),
          )
        : 0;

    return {
      id: order.id,
      orderNo: order.orderNo,
      status: order.status,
      origin: order.origin,
      historicalFacts: order.historicalFactsJson,
      totalAmount: order.totalAmount,
      currencyCode: order.currencyCode,
      promisedDate: effectivePromisedDate(order),
      balanceSummary: order.balanceSummary,
      nextAction: order.nextAction,
      paymentTerms: order.paymentTerms,
      incoterm: order.incoterm,
      linkedQuotationNo: order.linkedQuotationNo,
      lines,
      pipeline,
      paymentSummary: {
        state: balanceEntry ? 'available' : 'unavailable',
        source: balanceEntry ? 'finance_ledger' : null,
        total: balanceEntry?.originalAmount.toFixed(2) ?? null,
        paid: balanceEntry?.settledAmount.toFixed(2) ?? null,
        outstanding: balanceEntry?.openAmount.toFixed(2) ?? null,
        overdueDays,
        dueDate,
        currencyCode: balanceEntry?.currencyCode ?? order.currencyCode,
        sourceUpdatedAt: balanceEntry?.updatedAt.toISOString() ?? null,
      },
      shipments: shipments.map((s) => ({
        id: s.id,
        shipmentNo: s.shipmentNo,
        status: s.status,
        etaDate: s.etaDate,
        trackingRef: s.trackingRef,
        carrier: s.carrierName,
        mode: s.mode,
        fromLocation: s.fromLocation,
        toLocation: s.toLocation,
      })),
      documents: linkedDocs.filter(d => d.documentType !== 'quotation').map((d) => ({
        id: d.id,
        documentType: d.documentType,
        documentNo: d.documentNo,
        title: d.title,
        status: d.status,
      })),
      accountManager: await this.getAccountManager(p),
    };
  }

  async getMyRfqs(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) {
      return { items: [] };
    }

    const rfqs = await this.prismaService.salesRfq.findMany({
      where: livePortalRfqWhere(p.activeTenantId, p.companyId),
      include: { lines: true },
      orderBy: { receivedAt: 'desc' },
    });

    const threadIds = [...new Set(rfqs.flatMap((rfq) => rfq.sourceThreadId ? [rfq.sourceThreadId] : []))];
    const threads = threadIds.length ? await this.prismaService.salesIntakeThread.findMany({
      where: { id: { in: threadIds }, tenantId: p.activeTenantId, companyId: p.companyId },
      select: { id: true, tenantId: true, companyId: true, sourceType: true },
    }) : [];
    const channels = new Map(threads
      .filter((thread) => thread.tenantId === p.activeTenantId && thread.companyId === p.companyId)
      .map((thread) => [thread.id, ['email', 'telegram', 'whatsapp', 'manual', 'portal'].includes(thread.sourceType) ? thread.sourceType : null]));

    return {
      items: rfqs.map((rfq) => ({
        id: rfq.id,
        rfqNo: rfq.rfqNo,
        status: rfq.status,
        receivedAt: rfq.receivedAt,
        linesCount: rfq.lines.length,
        // Intake subjects are internal correspondence, not a customer-published RFQ title.
        subject: null,
        channel: rfq.sourceThreadId ? channels.get(rfq.sourceThreadId) ?? null : null,
        hasQuotation:
          Array.isArray(rfq.linkedQuotationsJson) &&
          (rfq.linkedQuotationsJson as unknown[]).length > 0,
      })),
    };
  }

  async createRfq(
    input: CreatePortalRfqInput,
    p: PortalPrincipal,
    idempotencyKey?: string,
    source: 'portal' | 'mcp' = 'portal',
  ) {
    const submissionId = idempotencyKey?.trim();
    if (!submissionId) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for portal RFQ creation',
      });
    }
    return this.tenantContext.run(p.activeTenantId, () =>
      this.createCapturedRfq(input, p, submissionId, source),
    );
  }

  private async createCapturedRfq(
    input: CreatePortalRfqInput,
    p: PortalPrincipal,
    submissionId: string,
    source: 'portal' | 'mcp',
  ) {
    const companyId = p.companyId ?? null;
    if (!p.canPlaceOrders) {
      throw noIdempotencyEffect(new ForbiddenException(
        'Order placement not enabled for your account. Contact your supplier.',
      ));
    }

    // FEAT-139: this path had no validation of any kind — the body was a plain
    // TypeScript interface, which carries no runtime metadata, so the global
    // ValidationPipe skipped it and whatever a customer sent went into the
    // database. A quantity of zero was storable, and an omitted one produced a
    // raw Prisma failure rather than an answer anyone could act on.
    const normalizedLines = normalizeRfqLines(input.lines);
    if (!normalizedLines.ok) {
      throw noIdempotencyEffect(new BadRequestException(normalizedLines.reason));
    }

    if (!this.prismaService.connectionEnabled) {
      throw noIdempotencyEffect(new ForbiddenException('Database not available'));
    }

    const actor: CaptureActor = {
      actorType: 'human' as const,
      actorId: p.portalUserId,
      actorName: p.name || p.email,
      actorRoleCode: 'portal_customer',
    };
    const fingerprint = JSON.stringify(input);
    const sourceChannel = source === 'mcp' ? 'mcp:portal-api' : 'portal:rfq';
    const capture = await this.captureService.receive(
      {
        sourceType: source,
        sourceChannel,
        deduplicationKey: submissionId,
        requestFingerprint: fingerprint,
        externalRef: submissionId,
      },
      actor,
    );
    if (capture.duplicate && (capture.capture.primaryEntityType || capture.capture.primaryEntityId)) {
      const { id: captureId, primaryEntityType, primaryEntityId } = capture.capture;
      if (primaryEntityType !== 'rfq' || !primaryEntityId) throw new NotFoundException('RFQ not found');
      // CaptureService matches tenant, channel, actor, key and request fingerprint.
      // A nullable company does not make every unbound RFQ visible. Require the
      // caller's own immutable receipt and original primary link before reading it.
      if (!companyId) {
        const ownedReceipt = await this.prismaService.captureRecord.findFirst({
          where: {
            id: captureId, tenantId: p.activeTenantId, sourceType: source, sourceChannel,
            dedupNamespace: `${sourceChannel}|human:${p.portalUserId}`,
            requestHash: createHash('sha256').update(fingerprint).digest('hex'),
            primaryEntityType, primaryEntityId,
            AND: [
              { events: { some: { tenantId: p.activeTenantId, eventType: 'received',
                actorType: 'human', actorId: p.portalUserId, actorRoleCode: 'portal_customer' } } },
              { events: { some: { tenantId: p.activeTenantId, eventType: 'operational_linked',
                actorType: 'human', actorId: p.portalUserId, actorRoleCode: 'portal_customer',
                detailJson: { equals: { entityType: 'rfq', entityId: primaryEntityId, role: 'primary' } } } } },
            ],
          },
          select: { id: true },
        });
        if (!ownedReceipt) throw new NotFoundException('RFQ not found');
      }
      const existing = await this.prismaService.salesRfq.findFirst({
        where: {
          id: primaryEntityId,
          ...(companyId ? livePortalRfqWhere(p.activeTenantId, companyId) : {
            tenantId: p.activeTenantId, requesterCompanyId: null, portalRequesterBindingJson: { equals: Prisma.DbNull },
          }),
        },
        select: { id: true, rfqNo: true },
      });
      if (!existing) throw new NotFoundException('RFQ not found');
      await this.ensurePortalRfqControlled(capture.capture, existing, input, actor);
      return existing;
    }
    if (capture.duplicate && !capture.requiresProcessing) {
      throw new BadRequestException(
        'Portal RFQ capture was already completed without a linked RFQ',
      );
    }

    const rfqNo = `PRF-${randomUUID().slice(0, 8).toUpperCase()}`;

    const rfq = await this.prismaService.$transaction(async (tx) => {
      const created = await tx.salesRfq.create({
        data: {
          tenantId: p.activeTenantId,
          rfqNo,
          requesterCompanyId: companyId,
          requesterCompanyName: p.companyName,
          responsibleUserName: 'portal',
          status: 'new',
          receivedAt: new Date(),
          targetResponseAt: input.desiredDate
            ? new Date(input.desiredDate)
            : null,
          notes: input.notes ?? null,
          lines: {
            create: normalizedLines.value.map((line, index) => ({
              lineNo: index + 1,
              requestedText: line.requestedText,
              quantity: line.quantity,
              uomCode: line.uomCode,
            })),
          },
        },
      });
      await this.captureService.linkOperational(
        capture.capture.id,
        {
          entityType: 'rfq',
          entityId: created.id,
          entityLabel: created.rfqNo,
          role: 'primary',
        },
        actor,
        tx,
      );
      await this.captureService.classify(
        capture.capture.id,
        {
          actionability: 'actionable',
          status: 'succeeded',
          intentCode: 'rfq.create',
          method: source === 'mcp' ? 'mcp-portal' : 'portal-form',
          version: 'v1',
        },
        actor,
        tx,
      );
      return created;
    });

    await this.ensurePortalRfqControlled(capture.capture, rfq, input, actor);

    return { id: rfq.id, rfqNo: rfq.rfqNo };
  }

  private async ensurePortalRfqControlled(
    capture: CaptureRecordItem,
    rfq: { id: string; rfqNo: string },
    input: CreatePortalRfqInput,
    actor: CaptureActor,
  ): Promise<void> {
    if (capture.controlledTaskId && capture.disposition === 'controlled_new') {
      return;
    }
    await this.captureService.ensureControlled(
      capture.id,
      {
        title: `Review portal RFQ ${rfq.rfqNo}`,
        detail: input.notes,
        nextAction: 'Review portal RFQ lines and start sourcing',
        responsibleRoleCode: 'sales',
        processKey: 'rfq',
        disposition: 'controlled_new',
      },
      actor,
    );
  }

  // BUG-115: let a customer attach a file (spec / drawing / photo) to one of
  // THEIR RFQs. The internal /attachments/upload endpoint is AuthGuard-only, so
  // the portal gets its own ownership-checked path. attachmentsService keys
  // tenancy off the AsyncLocalStorage tenant context (portal endpoints carry the
  // tenant on the principal, not in that context), so we establish it via
  // tenantContext.run() around the upload.
  async uploadRfqAttachment(
    rfqId: string,
    file: Express.Multer.File,
    p: PortalPrincipal,
  ): Promise<{
    id: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
  }> {
    if (!this.prismaService.connectionEnabled) {
      throw new ForbiddenException('Database not available');
    }
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    if (!p.companyId) throw new NotFoundException('RFQ not found');

    // Only attach to an RFQ owned by this customer (tenant + company) — never an
    // arbitrary id.
    const rfq = await this.prismaService.salesRfq.findFirst({
      where: {
        id: rfqId,
        ...livePortalRfqWhere(p.activeTenantId, p.companyId),
      },
      select: { id: true, rfqNo: true },
    });
    if (!rfq) {
      throw new NotFoundException('RFQ not found');
    }

    const actor = {
      id: p.portalUserId,
      login: p.email,
      displayName: p.name,
      tenantId: p.activeTenantId,
      roles: ['portal_user'],
      portalCompanyId: p.companyId,
      permissions: ['portal.rfq_create'],
    } as unknown as AuthUser;

    const record = await this.tenantContext.run(p.activeTenantId, () =>
      this.attachmentsService.uploadBinary(
        {
          entityType: 'rfq',
          entityId: rfq.id,
          entityLabel: rfq.rfqNo,
          category: 'specification',
        },
        file,
        actor,
      ),
    );

    return {
      id: record.id,
      fileName: record.fileName,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
    };
  }

  async getMyShipments(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) {
      return { items: [] };
    }

    const orders = await this.prismaService.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId: p.activeTenantId, companyId: p.companyId },
      select: { id: true, orderNo: true },
    });

    const orderIds = orders.map((o) => o.id);
    const orderNos = orders.map((o) => o.orderNo);
    if (orderNos.length === 0) return { items: [] };

    const shipments = await this.prismaService.logShipment.findMany({
      where: {
        tenantId: p.activeTenantId,
        OR: [
          { sourceSalesOrderId: { in: orderIds } },
          {
            sourceSalesOrderId: null,
            linkedSalesOrderNo: { in: orderNos },
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      items: shipments.map((s) => ({
        id: s.id,
        shipmentNo: s.shipmentNo,
        status: s.status,
        etaDate: s.etaDate,
        trackingRef: s.trackingRef,
        carrier: s.carrierName,
        mode: s.mode,
        fromLocation: s.fromLocation,
        toLocation: s.toLocation,
        linkedOrderNo: s.linkedSalesOrderNo,
        sourceUpdatedAt: s.updatedAt.toISOString(),
      })),
    };
  }

  async getMyShipment(id: string, p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) return null;

    const orders = await this.prismaService.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId: p.activeTenantId, companyId: p.companyId },
      select: { id: true, orderNo: true, tenantId: true, companyId: true, participantsJson: true },
    });
    const orderIds = orders.map((o) => o.id);
    const orderNos = orders.map((o) => o.orderNo);
    if (orderNos.length === 0) return null;

    const s = await this.prismaService.logShipment.findFirst({
      where: {
        id,
        tenantId: p.activeTenantId,
        OR: [
          { sourceSalesOrderId: { in: orderIds } },
          {
            sourceSalesOrderId: null,
            linkedSalesOrderNo: { in: orderNos },
          },
        ],
      },
      include: {
        lines: {
          orderBy: { createdAt: 'asc' },
          include: { product: { select: { internalCode: true } } },
        },
        events: { orderBy: { occurredAt: 'desc' } },
      },
    });

    if (!s) return null;

    const contents: PortalShipmentContentLine[] = s.lines.map((line) => ({
      productName: line.description,
      sku: line.product?.internalCode ?? '',
      quantity: line.quantity.toNumber(),
      uom: line.uom,
    }));
    const events = s.events.map((event) => ({
      label: event.eventType,
      hint: [event.occurredAt.toISOString(), event.location]
        .filter(Boolean)
        .join(' · '),
      state: 'done' as const,
      tone: this.portalShipmentEventTone(event.eventType),
      occurredAt: event.occurredAt.toISOString(),
      note: event.note || null,
    }));
    const dataState =
      contents.length > 0 && events.length > 0
        ? 'available'
        : contents.length > 0 || events.length > 0
          ? 'partial'
          : 'unavailable';
    const matchingOrders = orders.filter((order) =>
      order.tenantId === p.activeTenantId && order.companyId === p.companyId &&
      (s.sourceSalesOrderId ? order.id === s.sourceSalesOrderId : order.orderNo === s.linkedSalesOrderNo),
    );
    const linkedOrder = matchingOrders.length === 1 ? matchingOrders[0] : undefined;
    const participants = linkedOrder?.participantsJson;
    let receiverName: string | null = null;
    if (participants && typeof participants === 'object' && !Array.isArray(participants) &&
        participants.schemaVersion === 1 && ['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'].includes(String(participants.scheme))) {
      const shipTo = participants.shipTo;
      if (shipTo && typeof shipTo === 'object' && !Array.isArray(shipTo) &&
          typeof shipTo.companyId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shipTo.companyId) &&
          typeof shipTo.name === 'string' && shipTo.name.trim()) receiverName = shipTo.name.trim();
    }

    return {
      id: s.id,
      shipmentNo: s.shipmentNo,
      status: s.status,
      etaDate: s.etaDate,
      trackingRef: s.trackingRef,
      carrier: s.carrierName,
      mode: s.mode,
      fromLocation: s.fromLocation,
      toLocation: s.toLocation,
      linkedOrderNo: s.linkedSalesOrderNo,
      linkedOrderId: linkedOrder?.id ?? null,
      receiverName,
      canConfirmDelivery: false,
      dataState,
      source: 'shipment_ledger',
      sourceUpdatedAt: s.updatedAt.toISOString(),
      contents,
      events,
    };
  }

  async confirmDelivery(id: string, notes: string, p: PortalPrincipal) {
    void id;
    void notes;
    void p;
    throw new ForbiddenException({
      code: 'PORTAL_CAPABILITY_DISABLED',
      message:
        'Customer delivery confirmation is not enabled in the reference portal. Continue through the configured email or messenger channel.',
    });
  }

  private portalShipmentEventTone(
    eventType: string,
  ): PortalShipmentEventTone {
    if (/damage|shortage|discrepancy|hold/i.test(eventType)) return 'attention';
    if (/deliver|receive|complete|release/i.test(eventType)) return 'success';
    if (/dispatch|transit|custom/i.test(eventType)) return 'info';
    return 'neutral';
  }

  async getMyBalance(p: PortalPrincipal) {
    const generatedAt = new Date().toISOString();
    let creditLimit: { amount: string; currencyCode: string } | null = null;
    const unavailable = (reason: string) => ({
      state: 'unavailable' as const,
      reason,
      source: 'finance_ledger' as const,
      generatedAt,
      creditLimit,
      summary: {
        aggregateState: 'unavailable' as const,
        totalDebt: null as string | null,
        overdueDebt: null as string | null,
        entryCount: 0,
        currencyCode: null as string | null,
        currencyGroups: [] as Array<{
          currencyCode: string;
          totalDebt: string;
          overdueDebt: string;
          entryCount: number;
          agingBuckets: Array<{
            label: string;
            amount: number;
            tone: string;
          }>;
        }>,
        sourceUpdatedAt: null as string | null,
      },
      entries: [] as Array<Record<string, unknown>>,
      payments: [] as Array<Record<string, unknown>>,
    });

    if (!this.prismaService.connectionEnabled) {
      return unavailable('database_unavailable');
    }
    if (!p.companyId) return unavailable('company_scope_unavailable');

    const company = await this.prismaService.crmCompany.findFirst({
      where: { id: p.companyId, tenantId: p.activeTenantId },
      select: { id: true, tenantId: true, creditLimit: true, creditLimitCurrency: true },
    });
    if (company?.id === p.companyId && company.tenantId === p.activeTenantId &&
        company.creditLimit !== null && company.creditLimit.isFinite() && !company.creditLimit.isNegative() &&
        company.creditLimitCurrency && /^[A-Z]{3}$/.test(company.creditLimitCurrency)) {
      creditLimit = { amount: company.creditLimit.toFixed(), currencyCode: company.creditLimitCurrency };
    }

    const entries = await this.prismaService.finBalanceEntry.findMany({
      where: {
        tenantId: p.activeTenantId,
        companyId: p.companyId,
        kind: 'receivable',
      },
      include: {
        events: {
          where: { eventType: { in: ['settled', 'return_credit'] } },
          orderBy: { occurredAt: 'desc' },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (entries.length === 0) return unavailable('no_receivable_entries');

    const now = new Date();
    const groups = new Map<
      string,
      {
        totalDebt: number;
        overdueDebt: number;
        current: number;
        d30: number;
        d60: number;
        older: number;
        count: number;
      }
    >();
    const balanceEntries = entries.map((entry) => {
      const due = entry.dueDate ? new Date(entry.dueDate) : null;
      const ageDays =
        due && !Number.isNaN(due.getTime()) && entry.openAmount.greaterThan(0)
          ? Math.max(
              0,
              Math.floor(
                (now.getTime() - due.getTime()) / (24 * 60 * 60 * 1000),
              ),
            )
          : 0;
      const open = entry.openAmount.toNumber();
      const group = groups.get(entry.currencyCode) ?? {
        totalDebt: 0,
        overdueDebt: 0,
        current: 0,
        d30: 0,
        d60: 0,
        older: 0,
        count: 0,
      };
      group.totalDebt += open;
      group.count += 1;
      if (ageDays === 0) group.current += open;
      else {
        group.overdueDebt += open;
        if (ageDays <= 30) group.d30 += open;
        else if (ageDays <= 60) group.d60 += open;
        else group.older += open;
      }
      groups.set(entry.currencyCode, group);
      return {
        id: entry.id,
        referenceType: entry.referenceType,
        referenceNo: entry.referenceNo,
        orderId: entry.sourceSalesOrderId,
        dueAt: entry.dueDate,
        ageDays,
        originalAmount: entry.originalAmount.toFixed(2),
        settledAmount: entry.settledAmount.toFixed(2),
        openAmount: entry.openAmount.toFixed(2),
        currencyCode: entry.currencyCode,
        status: entry.status,
        sourceUpdatedAt: entry.updatedAt.toISOString(),
      };
    });
    const currencyGroups = Array.from(groups.entries())
      .map(([currencyCode, group]) => ({
        currencyCode,
        totalDebt: group.totalDebt.toFixed(2),
        overdueDebt: group.overdueDebt.toFixed(2),
        entryCount: group.count,
        agingBuckets: [
          { label: 'Current', amount: group.current, tone: 'success' },
          { label: '1–30d', amount: group.d30, tone: 'attention' },
          { label: '31–60d', amount: group.d60, tone: 'warning' },
          { label: '61+d', amount: group.older, tone: 'critical' },
        ],
      }))
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode));
    const single = currencyGroups.length === 1 ? currencyGroups[0]! : null;
    const payments = entries.flatMap((entry) =>
      entry.events.map((event) => ({
        id: event.id,
        at: event.occurredAt.toISOString(),
        method: event.sourceType,
        reference: event.sourceNo ?? event.sourceId,
        amount: event.signedAmount.abs().toFixed(2),
        appliedTo: entry.referenceNo,
        currencyCode: event.currencyCode,
        evidenceDocumentNo: event.evidenceDocumentNo,
      })),
    );

    return {
      state: 'available' as const,
      reason: null,
      source: 'finance_ledger' as const,
      generatedAt,
      creditLimit,
      summary: {
        aggregateState: single ? ('available' as const) : ('unavailable' as const),
        totalDebt: single?.totalDebt ?? null,
        overdueDebt: single?.overdueDebt ?? null,
        entryCount: entries.length,
        currencyCode: single?.currencyCode ?? null,
        currencyGroups,
        sourceUpdatedAt:
          entries[0]?.updatedAt.toISOString() ?? generatedAt,
      },
      entries: balanceEntries,
      payments,
    };
  }

  /**
   * Aggregated dashboard payload for /portal Overview screen (FEAT-103).
   * One round-trip — server collects 4 summary counts + action-needed list +
   * recent activity feed + balance snapshot + in-transit list. Each section
   * is dealer-scoped via companyId; nothing leaks across tenants.
   */
  async getMyOverview(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) {
      return {
        summary: {
          openRfqs: 0,
          pendingQuotations: 0,
          inTransit: 0,
          outstandingBalance: null,
          currencyCode: null,
        },
        actionNeeded: [],
        recentActivity: [],
        balance: {
          state: 'unavailable',
          totalDebt: null,
          overdueDebt: null,
          currencyCode: null,
          entryCount: 0,
          agingBuckets: [] as Array<{
            label: string;
            amount: number;
            tone: string;
          }>,
          sourceUpdatedAt: null,
        },
        inTransitShipments: [] as Array<{
          id: string;
          shipmentNo: string;
          status: string;
          etaDate: string | null;
          toLocation: string | null;
          progressPct: number | null;
          sourceUpdatedAt: string;
        }>,
      };
    }

    const tenantId = p.activeTenantId;
    const companyId = p.companyId;
    const now = new Date();
    const past7days = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [rfqs, quotations, orders, settlementEvents, trials] = await Promise.all([
      this.prismaService.salesRfq.findMany({
        where: livePortalRfqWhere(tenantId, companyId),
        orderBy: { receivedAt: 'desc' },
      }),
      this.portalQuotationRows(p),
      this.prismaService.salesOrder.findMany({
        where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId, companyId },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.finBalanceEvent.findMany({
        where: {
          tenantId, eventType: 'settled', sourceType: 'fiscal_document',
          signedAmount: { lt: 0 }, occurredAt: { gt: past7days, lte: now },
          balanceEntry: { tenantId, companyId, kind: 'receivable' },
          sourceFiscalDocument: { tenantId, companyId, status: 'issued', docType: { in: ['receipt', 'tax_invoice_receipt'] } },
        },
        select: {
          tenantId: true, eventType: true, sourceType: true, sourceId: true,
          sourceFiscalDocumentId: true, signedAmount: true, currencyCode: true, occurredAt: true,
          balanceEntry: { select: { tenantId: true, companyId: true, kind: true, currencyCode: true, sourceSalesOrderId: true } },
          sourceFiscalDocument: { select: { id: true, tenantId: true, companyId: true, status: true, docType: true, currencyCode: true, totalAmount: true, entityType: true, entityId: true } },
        },
      }),
      this.prismaService.trialCase.findMany({
        where: { tenantId, clientCompanyId: companyId, issuedAt: { gt: past7days, lte: now } },
        select: { tenantId: true, clientCompanyId: true, caseNo: true, issuedAt: true },
        orderBy: [{ issuedAt: 'desc' }, { caseNo: 'asc' }],
        take: 5,
      }),
    ]);

    const orderIds = orders.map((o) => o.id);
    const orderNos = orders.map((o) => o.orderNo);
    const shipments =
      orderNos.length > 0
        ? await this.prismaService.logShipment.findMany({
            where: {
              tenantId,
              OR: [
                { sourceSalesOrderId: { in: orderIds } },
                {
                  sourceSalesOrderId: null,
                  linkedSalesOrderNo: { in: orderNos },
                },
              ],
            },
            include: {
              lines: {
                select: { quantity: true, deliveredQty: true },
              },
            },
            orderBy: { createdAt: 'desc' },
          })
        : [];
    const balancePicture = await this.getMyBalance(p);

    // ── Summary counts ────────────────────────────────────────────────────
    const openRfqs = rfqs.filter(
      (r) => !['closed', 'cancelled'].includes(r.status),
    ).length;
    const pendingQuotations = quotations.filter(
      (q) => q.canAct,
    ).length;
    const inTransitStatuses = ['in_transit', 'dispatched', 'in_customs'];
    const inTransitShipmentsList = shipments.filter((s) =>
      inTransitStatuses.includes(s.status),
    );
    const inTransitCount = inTransitShipmentsList.length;

    const activeOrders = orders.filter(
      (o) => !['closed', 'cancelled'].includes(o.status),
    );
    const summaryCurrency = balancePicture.summary.currencyCode;

    // ── Action-needed list (mixed entities, sorted by urgency) ────────────
    const actionNeeded: PortalOverviewActionItem[] = [];

    // Quotations expiring within 7 days
    for (const q of quotations) {
      if (!q.canAct || !q.validUntil) continue;
      const validDate = new Date(q.validUntil);
      if (isNaN(validDate.getTime())) continue;
      const daysLeft = Math.ceil(
        (validDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000),
      );
      if (daysLeft < 0 || daysLeft > 7) continue;
      actionNeeded.push({
        id: q.quotationNo,
        entityType: 'quotation',
        title:
          daysLeft <= 1
            ? `Quotation expires in ${daysLeft <= 0 ? 'less than a day' : '1 day'}`
            : `Quotation expires in ${daysLeft} days`,
        meta: `${q.responsibleUserName ?? '—'}`,
        tone: daysLeft <= 1 ? 'critical' : 'attention',
        amount: q.totalAmount,
        currencyCode: q.currencyCode,
        cta: 'Accept',
        href: `/portal/quotations/${q.id}`,
      });
    }

    // Orders past their promisedDate or with nextAction
    for (const o of orders) {
      if (['closed', 'cancelled'].includes(o.status)) continue;
      if (o.nextAction) {
        actionNeeded.push({
          id: o.orderNo,
          entityType: 'order',
          title: o.nextAction,
          meta: `Order ${o.orderNo}`,
          tone: 'info',
          cta: 'Open',
          href: `/portal/orders/${o.id}`,
        });
      }
    }

    actionNeeded.sort((a, b) => {
      const order = { critical: 0, attention: 1, info: 2 } as const;
      return order[a.tone] - order[b.tone];
    });
    const trimmedActionNeeded = actionNeeded.slice(0, 5);

    // ── Recent activity (last 7 days, mixed) ──────────────────────────────
    const recentActivity: PortalOverviewActivityItem[] = [];

    for (const event of settlementEvents) {
      const document = event.sourceFiscalDocument;
      const entry = event.balanceEntry;
      // Check both linked authorities: their independent FKs are not tenant/company constraints.
      if (event.tenantId !== tenantId || entry.tenantId !== tenantId || entry.companyId !== companyId || entry.kind !== 'receivable' ||
          event.eventType !== 'settled' || event.sourceType !== 'fiscal_document' || !event.signedAmount.isNegative() ||
          !document || document.tenantId !== tenantId || document.companyId !== companyId || document.status !== 'issued' ||
          !['receipt', 'tax_invoice_receipt'].includes(document.docType) || document.entityType !== 'sales_order' ||
          !entry.sourceSalesOrderId || document.entityId !== entry.sourceSalesOrderId ||
          document.id !== event.sourceId || document.id !== event.sourceFiscalDocumentId ||
          document.currencyCode !== event.currencyCode || entry.currencyCode !== event.currencyCode ||
          !/^[A-Z]{3}$/.test(event.currencyCode) || !document.totalAmount.equals(event.signedAmount.negated()) ||
          event.occurredAt <= past7days || event.occurredAt > now) continue;
      recentActivity.push({
        icon: 'invoice', tone: 'success', messageKey: 'settlement_recorded',
        title: 'Settlement recorded', meta: `${event.currencyCode} ${event.signedAmount.negated().toFixed(2)}`,
        at: event.occurredAt.toISOString(),
      });
    }
    for (const trial of trials) {
      if (trial.tenantId !== tenantId || trial.clientCompanyId !== companyId || trial.issuedAt <= past7days || trial.issuedAt > now) continue;
      recentActivity.push({
        icon: 'box', tone: 'info', messageKey: 'trial_issued', title: 'Trial issued',
        meta: trial.caseNo, at: trial.issuedAt.toISOString(),
      });
    }

    for (const s of shipments) {
      if (
        s.status === 'delivered_to_customer' &&
        s.updatedAt &&
        s.updatedAt > past7days
      ) {
        recentActivity.push({
          icon: 'cube',
          tone: 'success',
          title: `Shipment ${s.shipmentNo} arrived`,
          meta: `${s.toLocation ?? '—'} · ${s.updatedAt.toISOString().slice(0, 10)}`,
          at: s.updatedAt.toISOString(),
        });
      }
    }
    for (const q of quotations) {
      if (q.status === 'sent' && q.createdAt > past7days) {
        recentActivity.push({
          icon: 'docs',
          tone: 'info',
          title: `New quotation ${q.quotationNo} sent`,
          meta: `${q.responsibleUserName ?? '—'}${q.validUntil ? ` · expires ${new Date(q.validUntil).toISOString().slice(0, 10)}` : ''}`,
          at: q.createdAt.toISOString(),
        });
      }
    }
    for (const o of orders) {
      if (o.status === 'confirmed' && o.createdAt > past7days) {
        recentActivity.push({
          icon: 'invoice',
          tone: 'success',
          title: `Order ${o.orderNo} confirmed`,
          meta: `${o.currencyCode} ${o.totalAmount}`,
          at: o.createdAt.toISOString(),
        });
      }
    }
    for (const r of rfqs) {
      if (
        r.receivedAt > past7days &&
        Array.isArray(r.linkedQuotationsJson) &&
        (r.linkedQuotationsJson as unknown[]).length > 0
      ) {
        recentActivity.push({
          icon: 'doc',
          tone: 'neutral',
          title: `RFQ ${r.rfqNo} received quote`,
          meta: `${r.receivedAt.toISOString().slice(0, 10)}`,
          at: r.receivedAt.toISOString(),
        });
      }
    }

    recentActivity.sort((a, b) => b.at.localeCompare(a.at) || a.title.localeCompare(b.title) || a.meta.localeCompare(b.meta));
    const trimmedActivity = recentActivity.slice(0, 5);

    // ── In-transit shipments (top 4 by ETA proximity) ─────────────────────
    const inTransitDisplay = inTransitShipmentsList.slice(0, 4).map((s) => {
      const total = s.lines.reduce(
        (sum, line) => sum + line.quantity.toNumber(),
        0,
      );
      const delivered = s.lines.reduce(
        (sum, line) => sum + line.deliveredQty.toNumber(),
        0,
      );
      return {
        id: s.id,
        shipmentNo: s.shipmentNo,
        status: s.status,
        etaDate: s.etaDate,
        toLocation: s.toLocation,
        progressPct:
          total > 0 ? Math.min(100, Math.round((delivered / total) * 100)) : null,
        sourceUpdatedAt: s.updatedAt.toISOString(),
      };
    });

    return {
      summary: {
        openRfqs,
        pendingQuotations,
        inTransit: inTransitCount,
        outstandingBalance: balancePicture.summary.totalDebt,
        currencyCode: summaryCurrency,
      },
      actionNeeded: trimmedActionNeeded,
      recentActivity: trimmedActivity,
      balance: {
        state: balancePicture.state,
        totalDebt: balancePicture.summary.totalDebt,
        overdueDebt: balancePicture.summary.overdueDebt,
        currencyCode: balancePicture.summary.currencyCode,
        entryCount: balancePicture.summary.entryCount,
        agingBuckets:
          balancePicture.summary.currencyGroups.length === 1
            ? balancePicture.summary.currencyGroups[0]!.agingBuckets
            : [],
        sourceUpdatedAt: balancePicture.summary.sourceUpdatedAt,
      },
      inTransitShipments: inTransitDisplay,
    };
  }

  getMyDocuments(p: PortalPrincipal) {
    return this.tenantContext.run(p.activeTenantId, () => this.listMyDocuments(p));
  }

  private async listMyDocuments(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) {
      return { items: [] };
    }

    const [orders, quotations] = await Promise.all([
      this.prismaService.salesOrder.findMany({
        where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }], tenantId: p.activeTenantId, companyId: p.companyId },
        select: { id: true },
      }),
      this.portalQuotationRows(p),
    ]);
    const orderIds = orders.map((order) => order.id);
    const quotationIds = quotations.map((quotation) => quotation.id);

    const [generated, fiscal, linked] = await Promise.all([
      this.prismaService.docGeneratedDocument.findMany({
        where: {
          tenantId: p.activeTenantId,
          sendStatus: 'sent',
          OR: [
            { entityType: 'sales_order', entityId: { in: orderIds } },
            { entityType: 'quotation', entityId: { in: quotationIds } },
          ],
        },
        select: { id: true, entityType: true, entityId: true, documentType: true, sourceRevisionNo: true, sourceRevisionId: true, title: true, sendStatus: true, updatedAt: true, artifactSize: true },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prismaService.fiscalDocument.findMany({
        where: {
          tenantId: p.activeTenantId,
          companyId: p.companyId,
          status: 'issued',
        },
        orderBy: { issuedAt: 'desc' },
      }),
      orderIds.length > 0
        ? this.prismaService.docLinkedDocument.findMany({
            where: {
              tenantId: p.activeTenantId,
              entityType: 'sales_order',
              entityId: { in: orderIds },
              status: { in: ['issued', 'sent', 'received'] },
              documentType: {
                in: ['quotation', 'invoice', 'specification', 'packing_list'],
              },
            },
            orderBy: { updatedAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const fiscalAvailability = new Map(await Promise.all(fiscal.map(async document => [document.id,
      this.documentArtifacts ? await this.documentArtifacts.portalCandidate('fiscal_document', document.id, p.activeTenantId, p.companyId!)
        : { visible: document.entityType === null && document.entityId === null, hasArtifact: false }] as const)));
    const linkedAvailability = new Map(await Promise.all(linked.map(async document => [document.id,
      this.documentArtifacts ? await this.documentArtifacts.portalCandidate('linked_document', document.id, p.activeTenantId, p.companyId!)
        : { visible: document.documentType !== 'quotation', hasArtifact: false }] as const)));
    const items = [
      ...generated.filter(document => (document.entityType !== 'quotation' && document.documentType !== 'quotation') || (document.entityType === 'quotation' && quotations.some(q => q.id === document.entityId && document.sourceRevisionNo !== null && portalQuotationRevision(q, p.companyId, document.sourceRevisionNo)?.revisionId === document.sourceRevisionId))).map((document) => ({
        id: document.id,
        documentType: document.documentType,
        documentNo:
          document.sourceRevisionNo !== null
            ? `rev-${document.sourceRevisionNo}`
            : '',
        title: document.title,
        status: document.sendStatus,
        source: 'generated_document' as const,
        sourceUpdatedAt: document.updatedAt.toISOString(),
        hasArtifact: Boolean(document.artifactSize && document.artifactSize > 0),
        downloadState: 'check_on_download' as const,
      })),
      ...fiscal.filter(document => fiscalAvailability.get(document.id)?.visible).map((document) => ({
        id: document.id,
        documentType: document.docType,
        documentNo: document.docNo,
        title: document.entityNo
          ? `${document.docType} · ${document.entityNo}`
          : document.docType,
        status: document.status,
        source: 'fiscal_document' as const,
        sourceUpdatedAt: document.updatedAt.toISOString(),
        hasArtifact: fiscalAvailability.get(document.id)?.hasArtifact ?? false,
        downloadState: fiscalAvailability.get(document.id)?.hasArtifact ? 'check_on_download' as const : 'provider_artifact_unavailable' as const,
      })),
      ...linked.filter(document => linkedAvailability.get(document.id)?.visible).map((document) => ({
        id: document.id,
        documentType: document.documentType,
        documentNo: document.documentNo,
        title: document.title,
        status: document.status,
        source: 'linked_document' as const,
        sourceUpdatedAt: document.updatedAt.toISOString(),
        hasArtifact: linkedAvailability.get(document.id)?.hasArtifact ?? false,
        downloadState: linkedAvailability.get(document.id)?.hasArtifact ? 'check_on_download' as const : 'linked_artifact_unavailable' as const,
      })),
    ].sort((a, b) => b.sourceUpdatedAt.localeCompare(a.sourceUpdatedAt));

    return {
      state: 'available' as const,
      sourceUpdatedAt: items[0]?.sourceUpdatedAt ?? null,
      items,
    };
  }

  // ── Portal Quotations ────────────────────────────────────────────────────

  async getMyDocumentArtifact(source: string, id: string, p: PortalPrincipal): Promise<Buffer> {
    if (!['generated_document', 'fiscal_document', 'linked_document'].includes(source)) throw new BadRequestException('Unsupported document source');
    if (!this.prismaService.connectionEnabled || !p.companyId) throw new NotFoundException('Document not found');
    if ((source === 'fiscal_document' || source === 'linked_document') && this.documentArtifacts) {
      const membership = await this.prismaService.portalUserTenant.findFirst({ where: {
        tenantId: p.activeTenantId, portalUserId: p.portalUserId, companyId: p.companyId, status: 'active',
      }, select: { id: true } });
      if (!membership) throw new UnauthorizedException('Portal access revoked');
      return this.documentArtifacts.portalRead(source, id, p.activeTenantId, p.companyId);
    }
    if (source === 'fiscal_document') {
      const doc = await this.prismaService.fiscalDocument.findFirst({ where: { id, tenantId: p.activeTenantId, companyId: p.companyId, status: 'issued' }, select: { id: true } });
      if (!doc) throw new NotFoundException('Document not found');
      throw new NotFoundException({ code: 'PORTAL_PROVIDER_ARTIFACT_UNAVAILABLE', message: 'Provider artifact is not available for download' });
    }
    const doc = source === 'generated_document'
      ? await this.prismaService.docGeneratedDocument.findFirst({ where: { id, tenantId: p.activeTenantId, sendStatus: 'sent' }, select: { entityType: true, entityId: true, documentType: true, sourceRevisionNo: true, sourceRevisionId: true } })
      : await this.prismaService.docLinkedDocument.findFirst({ where: { id, tenantId: p.activeTenantId, entityType: 'sales_order', status: { in: ['issued', 'sent', 'received'] }, documentType: { in: ['quotation', 'invoice', 'specification', 'packing_list'] } }, select: { entityType: true, entityId: true, documentType: true } });
    if (!doc || (doc.documentType === 'quotation' && doc.entityType !== 'quotation')) throw new NotFoundException('Document not found');
    if (doc.entityType === 'sales_order') {
      const owned = await this.prismaService.salesOrder.findFirst({ where: { id: doc.entityId, tenantId: p.activeTenantId, companyId: p.companyId, origin: { not: 'external_history' }, status: { not: 'historical_executed' } }, select: { id: true } });
      if (!owned) throw new NotFoundException('Document not found');
    } else if (doc.entityType === 'quotation') {
      const owned = await this.prismaService.salesQuotation.findFirst({ where: { id: doc.entityId, tenantId: p.activeTenantId } });
      if (!owned || !('sourceRevisionNo' in doc) || typeof doc.sourceRevisionNo !== 'number' || !('sourceRevisionId' in doc)) throw new NotFoundException('Document not found');
      const revision = portalQuotationRevision(owned, p.companyId, doc.sourceRevisionNo);
      if (!revision || revision.revisionId !== doc.sourceRevisionId) throw new NotFoundException('Document not found');
    } else throw new NotFoundException('Document not found');
    if (source === 'linked_document') throw new NotFoundException({ code: 'PORTAL_LINKED_ARTIFACT_UNAVAILABLE', message: 'Linked document has no verified artifact mapping' });
    const artifact = await this.prismaService.docGeneratedDocument.findFirst({ where: { id, tenantId: p.activeTenantId, sendStatus: 'sent', entityType: doc.entityType, entityId: doc.entityId }, select: { pdfContent: true, artifactSha256: true, artifactSize: true } });
    if (!artifact?.pdfContent?.length) throw new NotFoundException({ code: 'PORTAL_ARTIFACT_UNAVAILABLE', message: 'PDF artifact not found' });
    const bytes = Buffer.from(artifact.pdfContent);
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-' ||
      (artifact.artifactSize !== null && artifact.artifactSize !== bytes.length) ||
      (artifact.artifactSha256 !== null && createHash('sha256').update(bytes).digest('hex') !== artifact.artifactSha256)) {
      throw new BadRequestException({ code: 'PORTAL_ARTIFACT_INVALID', message: 'PDF artifact failed integrity validation' });
    }
    return bytes;
  }

  private async portalQuotationRows(p: PortalPrincipal) {
    if (!p.companyId || !this.prismaService.connectionEnabled) return [];
    const ids = await this.prismaService.$queryRaw<Array<{ id: string }>>`
      SELECT q.id FROM sales_quotations q WHERE q."tenantId"=${p.activeTenantId}
      AND (q."requesterCompanyId"=${p.companyId}::uuid OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(q."revisionsJson")='array' THEN q."revisionsJson" ELSE '[]'::jsonb END) r
        WHERE r->'participants'->'quoteRecipient'->>'companyId'=${p.companyId}))`;
    const rows = await this.prismaService.salesQuotation.findMany({ where: { tenantId: p.activeTenantId, id: { in: ids.map(row => row.id) } }, orderBy: { createdAt: 'desc' } });
    return rows.flatMap(row => {
      const revision = portalQuotationRevision(row, p.companyId);
      return revision ? [{ ...row, canAct: portalQuotationCanAct(row, p.companyId), currencyCode: revision.currencyCode, totalAmount: revision.totalAmount, validUntil: revision.validUntil,
        status: revision.revisionNo === row.currentRevisionNo ? row.status : revision.status }] : [];
    });
  }

  async getMyQuotations(p: PortalPrincipal) {
    const quotations = await this.portalQuotationRows(p);
    return { items: quotations.map(q => ({ id: q.id, quotationNo: q.quotationNo, status: q.status, currencyCode: q.currencyCode, totalAmount: q.totalAmount, validUntil: q.validUntil, responsibleUser: q.responsibleUserName, createdAt: q.createdAt.toISOString() })) };
  }
  async getMyQuotation(id: string, p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled || !p.companyId) return null;

    const q = await this.prismaService.salesQuotation.findFirst({ where: { id, tenantId: p.activeTenantId } });
    if (!q) return null;
    const selected = portalQuotationRevision(q, p.companyId);
    if (!selected) return null;
    const currentRevision = selected as unknown as Record<string, unknown>;
    const lines =
      (currentRevision?.lines as Array<Record<string, unknown>> | undefined) ??
      [];

    return {
      id: q.id,
      quotationNo: q.quotationNo,
      status: selected.revisionNo === q.currentRevisionNo ? q.status : selected.status,
      currencyCode: selected.currencyCode,
      totalAmount: selected.totalAmount,
      validUntil: selected.validUntil,
      responsibleUser: q.responsibleUserName,
      customerMessage: selected.revisionNo === q.currentRevisionNo ? q.customerMessage : '',
      revisionId: selected.revisionId, revisionNo: selected.revisionNo, revisionSnapshotHash: quotationRevisionSnapshotHash(selected),
      participants: selected.participants ?? null,
      createdAt: q.createdAt.toISOString(),
      incoterm: (currentRevision?.incoterm as string) ?? '',
      paymentTerms: (currentRevision?.paymentTerms as string) ?? '',
      // FEAT-141: `totalAmount` is the subtotal, before tax. It was handed to
      // the buyer labelled "Total", so a domestic quotation understated what
      // they were accepting by the whole VAT. The position comes from the
      // snapshot already pinned on the revision — the same one the operator
      // screen and the PDF read — and is never recomputed here.
      ...portalQuotationTotals(selected.totalAmount, selected.currencyCode, selected.vat),
      lines: lines.map((l) => ({
        requestedText: l.requestedText as string,
        quantity: l.quantity as number,
        uom: l.uom as string,
        unitPrice: l.unitPrice as string,
        lineTotal: l.lineTotal as string,
      })),
      notOfferedLines: (
        Array.isArray(currentRevision?.notOfferedLines)
          ? currentRevision.notOfferedLines
          : []
      ).filter((line): line is { requestedText: string; reason: string } =>
        !!line && typeof line === 'object' &&
        typeof line.requestedText === 'string' &&
        typeof line.reason === 'string',
      ).map((line) => ({
        requestedText: line.requestedText,
        reason: line.reason,
      })),
      canAct: portalQuotationCanAct(q, p.companyId),
    };
  }

  async acceptQuotation(id: string, p: PortalPrincipal, expected?: PortalRevisionRef) {
    return this.tenantContext.run(p.activeTenantId, async () => {
      const quotation = await this.verifyPortalQuotationAccess(id, p, expected);
      if (quotation.status !== 'sent') {
        throw noIdempotencyEffect(new BadRequestException(
          'Quotation is not in a state that can be accepted',
        ));
      }

      if (quotation.validUntil) {
        const validDate = new Date(quotation.validUntil);
        if (!isNaN(validDate.getTime()) && validDate < new Date()) {
          throw noIdempotencyEffect(new BadRequestException(
            'Quotation has expired and can no longer be accepted',
          ));
        }
      }

      const portalActor = this.buildPortalActor(p);
      const soResult = await this.quotationsService.createSalesOrderFromPortal(
        id,
        portalActor,
        this.portalActionProof(quotation, p),
      );

      return {
        ok: true,
        message: 'Quotation accepted. Sales order created.',
        salesOrderNo: soResult.orderNo,
      };
    });
  }

  async declineQuotation(id: string, reason: string, p: PortalPrincipal, expected?: PortalRevisionRef) {
    return this.tenantContext.run(p.activeTenantId, async () => {
      const quotation = await this.verifyPortalQuotationAccess(id, p, expected);
      if (quotation.status !== 'sent') {
        throw noIdempotencyEffect(new BadRequestException(
          'Quotation is not in a state that can be declined',
        ));
      }

      await this.quotationsService.mutatePortalQuotation(id, 'decline', reason, p.email, this.portalActionProof(quotation, p));
      return { ok: true, message: 'Quotation declined.' };
    });
  }

  async requestDiscussion(id: string, message: string, p: PortalPrincipal, expected?: PortalRevisionRef) {
    return this.tenantContext.run(p.activeTenantId, async () => {
      const quotation = await this.verifyPortalQuotationAccess(id, p, expected);
      if (quotation.status !== 'sent') {
        throw noIdempotencyEffect(new BadRequestException(
          'Quotation is not in a state that allows discussion',
        ));
      }

      if (!message.trim()) {
        throw noIdempotencyEffect(new BadRequestException('Message is required'));
      }

      await this.quotationsService.mutatePortalQuotation(id, 'discussion', message, p.email, this.portalActionProof(quotation, p));

      return { ok: true, message: 'Discussion request sent to manager.' };
    });
  }

  private portalActionProof(quotation: Parameters<typeof portalQuotationRevision>[0], p: PortalPrincipal) {
    const revision = portalQuotationRevision(quotation, p.companyId, quotation.currentRevisionNo);
    if (!revision || !p.companyId) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
    return { companyId: p.companyId, revisionId: revision.revisionId, revisionNo: revision.revisionNo, revisionSnapshotHash: quotationRevisionSnapshotHash(revision) };
  }

  private async verifyPortalQuotationAccess(id: string, p: PortalPrincipal, expected?: PortalRevisionRef) {
    if (!this.prismaService.connectionEnabled || !p.companyId) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
    const q = await this.prismaService.salesQuotation.findFirst({ where: { id, tenantId: p.activeTenantId } });
    if (!q || !portalQuotationCanAct(q, p.companyId)) throw noIdempotencyEffect(new NotFoundException('Quotation not found'));
    const revision = portalQuotationRevision(q, p.companyId, q.currentRevisionNo)!;
    if ((revision.participants || expected) && (!expected || expected.revisionId !== revision.revisionId || expected.revisionNo !== revision.revisionNo || expected.revisionSnapshotHash !== quotationRevisionSnapshotHash(revision))) throw noIdempotencyEffect(new BadRequestException('Confirm the exact displayed quotation revision'));
    return q;
  }
  private buildPortalActor(p: PortalPrincipal) {
    return {
      id: p.portalUserId,
      tenantId: p.activeTenantId,
      login: p.email,
      displayName: p.name,
      roles: ['customer_manager'],
      permissions: [] as import('../auth/auth.types').PermissionCode[],
    };
  }

  async getTenantList(p: PortalPrincipal) {
    if (!this.prismaService.connectionEnabled) return { tenants: [] };

    const memberships = await this.prismaService.portalUserTenant.findMany({
      where: { portalUserId: p.portalUserId, status: 'active' },
    });

    return {
      tenants: memberships.map((m) => ({
        tenantId: m.tenantId,
        companyName: m.companyName,
        active: m.tenantId === p.activeTenantId,
      })),
    };
  }

  async updateSettings(
    p: PortalPrincipal,
    input: { lang?: string; telegramChatId?: string | null },
  ): Promise<{ token: string }> {
    if (!this.prismaService.connectionEnabled)
      throw new BadRequestException('Database not available');

    if (input.telegramChatId !== undefined) throw new BadRequestException('Use verified Telegram linking');
    const VALID_LANGS = ['en', 'ru', 'he'];
    const lang =
      input.lang && VALID_LANGS.includes(input.lang) ? input.lang : p.lang;

    await this.prismaService.portalUserTenant.updateMany({
      where: { portalUserId: p.portalUserId, tenantId: p.activeTenantId },
      data: {
        lang,

      },
    });

    // Return fresh token with updated lang
    const user = await this.prismaService.portalUser.findUniqueOrThrow({
      where: { id: p.portalUserId },
      include: { tenants: { where: { status: 'active' } } },
    });
    const membership = user.tenants.find(
      (t) => t.tenantId === p.activeTenantId,
    )!;
    const token = this.portalAuth.signToken(
      user,
      membership,
      user.tenants.map((t) => t.tenantId),
    );
    return { token };
  }

  async changePassword(
    p: PortalPrincipal,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled)
      throw new BadRequestException('Database not available');
    assertNewPassword(newPassword);

    const user = await this.prismaService.portalUser.findUniqueOrThrow({
      where: { id: p.portalUserId },
    });
    if (
      !user.passwordHash ||
      !verifyPassword(currentPassword, user.passwordHash)
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const newHash = hashPassword(newPassword);
    await this.prismaService.$transaction(async tx => {
    const member = await lockActivePortalMembership(tx, p.activeTenantId, p.portalUserId);
    if (p.authorizationEpoch !== undefined && member.portalUser.authorizationEpoch !== p.authorizationEpoch) throw new UnauthorizedException('Portal access revoked');
    // Each successful password change advances the epoch used to revoke every
    // existing portal browser session on its next request. Portal API tokens
    // are separate integration credentials and are not affected by this change.
    const updated = await tx.portalUser.updateMany({
      where: { id: p.portalUserId, passwordHash: user.passwordHash },
      data: {
        passwordHash: newHash,
        authorizationEpoch: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    });
  }
}
