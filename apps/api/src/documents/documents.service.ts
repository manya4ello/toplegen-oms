import { assertShipmentDocumentBuyer, shipmentBuyerFields } from '../sales-orders/shipment-buyer';
import { assertOperationalPurchaseOrder, assertOperationalShipment } from '../procurement/purchase-order-origin';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { cloneDefaultDocuments, DEFAULT_DOCUMENTS } from './documents.seed';
import { assertOperationalSalesOrder, assertSalesOrderCustomerResolved } from '../sales-orders/sales-order-history';
import type {
  LinkedDocumentSummary,
  UpdateDocumentStatusRequest,
} from './documents.types';

@Injectable()
export class DocumentsService implements OnModuleInit {
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's document lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed.
  // Stores the load PROMISE so concurrent cold loads for the same tenant share
  // one load and a rejected load is never left cached. Mirrors ClaimsService.
  private documentsByTenant = new Map<
    string,
    Promise<LinkedDocumentSummary[]>
  >();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    // Buckets load lazily per tenant via getDocuments(); only seed at startup.
    await this.seedIfNeeded();
  }

  /**
   * The current tenant's document bucket, loaded from the DB on first access.
   * Every read AND write goes through this, so all access is scoped to the
   * requesting tenant and never sees/mutates another tenant's document.
   */
  private getDocuments(): Promise<LinkedDocumentSummary[]> {
    const tid = this.tenantContext.getTenantId();
    return this.documentsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<LinkedDocumentSummary[]> {
    const bucket = (
      this.prismaService.connectionEnabled
        ? this.loadFromPrisma()
        : Promise.resolve(cloneDefaultDocuments())
    ).catch((err) => {
      this.documentsByTenant.delete(tid);
      throw err;
    });
    this.documentsByTenant.set(tid, bucket);
    return bucket;
  }

  async listEntityDocuments(entityType: string, entityId: string) {
    const documents = await this.getDocuments();
    return documents.filter(
      (item) => item.entityType === entityType && item.entityId === entityId,
    );
  }

  async listDocuments() {
    const documents = await this.getDocuments();
    return [...documents];
  }

  async updateDocumentStatus(
    documentId: string,
    input: UpdateDocumentStatusRequest,
    actor: AuthUser,
  ): Promise<{ document: LinkedDocumentSummary }> {
    const documents = await this.getDocuments();
    const document = documents.find((item) => item.id === documentId);

    if (!document) {
      throw new NotFoundException('Document not found');
    }

    this.assertEntityMutationPermission(document.entityType, actor);

    if (document.entityType === 'sales_order' && this.prismaService.connectionEnabled) {
      const parent = await this.prismaService.salesOrder.findFirst({
        where: { id: document.entityId, tenantId: this.tenantContext.getTenantId() },
        select: { id: true, origin: true, status: true, companyId: true, poBuyerKey: true },
      });
      if (!parent) throw new NotFoundException('Sales order not found');
      assertOperationalSalesOrder(parent);
      assertSalesOrderCustomerResolved(parent);
    }

    if (document.entityType === 'purchase_order' && this.prismaService.connectionEnabled) {
      const parent = await this.prismaService.procPurchaseOrder.findFirst({
        where: { id: document.entityId, tenantId: this.tenantContext.getTenantId() },
        select: { id: true, origin: true, status: true },
      });
      if (!parent) throw new NotFoundException('Purchase order not found');
      assertOperationalPurchaseOrder(parent);
    }

    if (document.entityType === 'shipment' && this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const shipment = await this.prismaService.logShipment.findFirst({
        where: { id: document.entityId, tenantId },
        select: { id: true, origin: true, status: true, sourcePurchaseOrderId: true, linkedPurchaseOrderJson: true, ...shipmentBuyerFields },
      });
      if (!shipment) throw new NotFoundException('Shipment not found');
      assertOperationalShipment(shipment);
      await assertShipmentDocumentBuyer(this.prismaService,tenantId,shipment);
      const legacy = shipment.linkedPurchaseOrderJson as { id?: string } | null;
      const parentIds = new Set([shipment.sourcePurchaseOrderId, legacy?.id].filter((id): id is string => !!id));
      if (parentIds.size === 0 && (shipment.origin ?? 'sourced') !== 'sourced') {
        throw new NotFoundException('Source purchase order not found');
      }
      for (const id of parentIds) {
        const parent = await this.prismaService.procPurchaseOrder.findFirst({
          where: { id, tenantId }, select: { id: true, origin: true, status: true },
        });
        if (!parent) throw new NotFoundException('Source purchase order not found');
        assertOperationalPurchaseOrder(parent);
      }
    }

    const previousStatus = document.status;

    // Compute next values locally and persist FIRST; only mutate the in-memory
    // record after the write is confirmed. This keeps the cache in sync with the
    // DB on EVERY failure mode — count=0 (foreign/missing) and a rejected/throwing
    // updateMany alike never leave a stale in-memory status (BUG-131/U1).
    const nextStatus = input.status;
    const nextTitle = input.title?.trim() || document.title;
    const nextFileCount = input.fileCount ?? document.fileCount;
    const nextUpdatedAt = new Date().toISOString();

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const res = await this.prismaService.docLinkedDocument.updateMany({
        where: { id: document.id, tenantId },
        data: {
          status: nextStatus,
          title: nextTitle,
          fileCount: nextFileCount,
          updatedAtText: nextUpdatedAt,
        },
      });
      if (res.count === 0) {
        throw new NotFoundException('Document not found');
      }
    }

    document.status = nextStatus;
    document.title = nextTitle;
    document.fileCount = nextFileCount;
    document.updatedAt = nextUpdatedAt;

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'document.status_updated',
      entityType: 'document',
      entityId: document.id,
      entityLabel: document.documentNo,
      detail: {
        previousStatus,
        nextStatus: document.status,
        entityType: document.entityType,
        entityId: document.entityId,
      },
    });

    return { document };
  }

  private assertEntityMutationPermission(
    entityType: string,
    actor: AuthUser,
  ): void {
    const permissionByEntity: Partial<Record<string, PermissionCode>> = {
      rfq: 'rfq.write',
      quotation: 'quotation.manage',
      sales_order: 'sales_order.manage',
      shipment: 'shipment.write',
      balance_entry: 'balances.write',
      purchase_order: 'purchase_order.write',
    };
    const required = permissionByEntity[entityType];

    if (!required || !actor.permissions.includes(required)) {
      throw new ForbiddenException(
        `Missing permission to update ${entityType} documents`,
      );
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.docLinkedDocument.count();

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    for (const entry of DEFAULT_DOCUMENTS) {
      await this.prismaService.docLinkedDocument.upsert({
        where: { id: entry.id },
        update: {
          entityType: entry.entityType,
          entityId: entry.entityId,
          documentType: entry.documentType,
          documentNo: entry.documentNo,
          title: entry.title,
          status: entry.status,
          fileCount: entry.fileCount,
          updatedAtText: entry.updatedAt,
        },
        create: {
          id: entry.id,
          tenantId: this.tenantContext.getTenantId(),
          entityType: entry.entityType,
          entityId: entry.entityId,
          documentType: entry.documentType,
          documentNo: entry.documentNo,
          title: entry.title,
          status: entry.status,
          fileCount: entry.fileCount,
          updatedAtText: entry.updatedAt,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_DOCUMENTS.map((e) => e.id);
    await this.prismaService.docLinkedDocument.deleteMany({
      where: { id: { in: ids } },
    });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<LinkedDocumentSummary[]> {
    const documents = await this.prismaService.docLinkedDocument.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { documentNo: 'asc' },
    });

    return documents.map((entry) => ({
      id: entry.id,
      entityType: entry.entityType,
      entityId: entry.entityId,
      documentType: entry.documentType,
      documentNo: entry.documentNo,
      title: entry.title,
      status: entry.status as LinkedDocumentSummary['status'],
      fileCount: entry.fileCount,
      updatedAt: entry.updatedAtText,
    }));
  }
}
