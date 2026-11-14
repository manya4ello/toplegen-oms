import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { parseRefMarker, type EntityRefType } from './inbox-ref-parser';

export interface EntitySearchResult {
  id: string;
  entityType: EntityRefType;
  entityRef: string; // human-readable number e.g. "RFQ-2026-0042"
  label: string; // e.g. "Acme Ltd — 5 lines"
  url: string; // frontend route
}

export interface LinkEntityRequest {
  entityType: EntityRefType;
  entityId: string;
  entityRef: string; // human-readable number
}

const ENTITY_URLS: Record<EntityRefType, string> = {
  rfq: '/app/rfqs',
  supplier_inquiry: '/app/procurement',
  sales_order: '/app/sales-orders',
  purchase_order: '/app/procurement',
  shipment: '/app/logistics',
  claim: '/app/claims',
};

@Injectable()
export class InboxEntityLinkService {
  private readonly logger = new Logger(InboxEntityLinkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /** Search entities of a given type by reference number (partial match). */
  async search(
    entityType: EntityRefType,
    q: string,
  ): Promise<EntitySearchResult[]> {
    const tenantId = this.tenantContext.getTenantId();
    const query = q.trim().toUpperCase();

    switch (entityType) {
      case 'rfq': {
        const rows = await this.prisma.salesRfq.findMany({
          where: { tenantId, rfqNo: { contains: query, mode: 'insensitive' } },
          orderBy: { receivedAt: 'desc' },
          take: 10,
        });
        return rows.map((r) => ({
          id: r.id,
          entityType,
          entityRef: r.rfqNo,
          label: `${r.rfqNo} — ${r.requesterCompanyName}`,
          url: `${ENTITY_URLS.rfq}/${r.id}`,
        }));
      }

      case 'supplier_inquiry': {
        const rows = await this.prisma.procSupplierInquiry.findMany({
          where: {
            tenantId,
            inquiryNo: { contains: query, mode: 'insensitive' },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        return rows.map((row) => ({
          id: row.id,
          entityType,
          entityRef: row.inquiryNo,
          label: `${row.inquiryNo} — ${row.supplierCompanyName}`,
          url: `${ENTITY_URLS.supplier_inquiry}?inquiryId=${encodeURIComponent(row.id)}`,
        }));
      }

      case 'sales_order': {
        const rows = await this.prisma.salesOrder.findMany({
          where: {
            tenantId,
            orderNo: { contains: query, mode: 'insensitive' },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        return rows.map((r) => ({
          id: r.id,
          entityType,
          entityRef: r.orderNo,
          label: `${r.orderNo} — ${r.customerCompanyName}`,
          url: `${ENTITY_URLS.sales_order}/${r.id}`,
        }));
      }

      case 'purchase_order': {
        const rows = await this.prisma.procPurchaseOrder.findMany({
          where: { tenantId, poNo: { contains: query, mode: 'insensitive' } },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        return rows.map((r) => ({
          id: r.id,
          entityType,
          entityRef: r.poNo,
          label: `${r.poNo} — ${r.supplierCompanyName}`,
          url: `${ENTITY_URLS.purchase_order}/${r.id}`,
        }));
      }

      case 'shipment': {
        const rows = await this.prisma.logShipment.findMany({
          where: {
            tenantId,
            shipmentNo: { contains: query, mode: 'insensitive' },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        return rows.map((r) => ({
          id: r.id,
          entityType,
          entityRef: r.shipmentNo,
          label: `${r.shipmentNo} — ${r.routeLabel}`,
          url: `${ENTITY_URLS.shipment}/${r.id}`,
        }));
      }

      case 'claim': {
        const rows = await this.prisma.claim.findMany({
          where: {
            tenantId,
            claimNo: { contains: query, mode: 'insensitive' },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
        return rows.map((r) => ({
          id: r.id,
          entityType,
          entityRef: r.claimNo,
          label: `${r.claimNo} — ${r.clientCompanyName}`,
          url: `${ENTITY_URLS.claim}/${r.id}`,
        }));
      }

      default:
        return [];
    }
  }

  /** Resolve a ref marker string (e.g. "RFQ-2026-0042") to an entity ID. */
  async resolveRef(
    entityRef: string,
    entityType: EntityRefType,
  ): Promise<string | null> {
    const tenantId = this.tenantContext.getTenantId();

    try {
      switch (entityType) {
        case 'rfq': {
          const r = await this.prisma.salesRfq.findFirst({
            where: { tenantId, rfqNo: entityRef },
          });
          return r?.id ?? null;
        }
        case 'supplier_inquiry': {
          const row = await this.prisma.procSupplierInquiry.findFirst({
            where: { tenantId, inquiryNo: entityRef },
          });
          return row?.id ?? null;
        }
        case 'sales_order': {
          const r = await this.prisma.salesOrder.findFirst({
            where: { tenantId, orderNo: entityRef },
          });
          return r?.id ?? null;
        }
        case 'purchase_order': {
          const r = await this.prisma.procPurchaseOrder.findFirst({
            where: { tenantId, poNo: entityRef },
          });
          return r?.id ?? null;
        }
        case 'shipment': {
          const r = await this.prisma.logShipment.findFirst({
            where: { tenantId, shipmentNo: entityRef },
          });
          return r?.id ?? null;
        }
        case 'claim': {
          const r = await this.prisma.claim.findFirst({
            where: { tenantId, claimNo: entityRef },
          });
          return r?.id ?? null;
        }
        default:
          return null;
      }
    } catch (err) {
      this.logger.warn(
        `resolveRef failed for ${entityRef}: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
      return null;
    }
  }

  /**
   * Try to auto-detect a ref marker in the subject line and link the thread.
   * Used on incoming email/message ingestion. Fire-and-forget safe.
   */
  async autoLinkFromSubject(threadId: string, subject: string): Promise<void> {
    if (!this.prisma.connectionEnabled) return;

    const parsed = parseRefMarker(subject);
    if (!parsed) return;

    const entityId = await this.resolveRef(parsed.entityRef, parsed.entityType);
    if (!entityId) {
      this.logger.debug(
        `autoLink: ref ${parsed.entityRef} not found in tenant`,
      );
      return;
    }

    await this.linkEntity(threadId, {
      entityType: parsed.entityType,
      entityId,
      entityRef: parsed.entityRef,
    });

    this.logger.log(
      `autoLink: thread ${threadId} linked to ${parsed.entityType} ${parsed.entityRef}`,
    );
  }

  /** Link a thread to any entity type. */
  async linkEntity(threadId: string, req: LinkEntityRequest): Promise<void> {
    if (!this.prisma.connectionEnabled) return;

    await this.prisma.salesIntakeThread.updateMany({
      where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
      data: {
        linkedEntityType: req.entityType,
        linkedEntityId: req.entityId,
        linkedEntityRef: req.entityRef,
        // Keep linkedRfqId in sync for backwards compat
        ...(req.entityType === 'rfq'
          ? { linkedRfqId: req.entityId, status: 'converted' }
          : { status: 'linked' }),
      },
    });
  }

  /** Remove entity link from a thread. */
  async unlinkEntity(threadId: string): Promise<void> {
    if (!this.prisma.connectionEnabled) return;

    await this.prisma.salesIntakeThread.updateMany({
      where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
      data: {
        linkedEntityType: null,
        linkedEntityId: null,
        linkedEntityRef: null,
        linkedRfqId: null,
        status: 'new',
      },
    });
  }

  entityUrl(entityType: EntityRefType, entityId: string): string {
    return `${ENTITY_URLS[entityType]}/${entityId}`;
  }
}
