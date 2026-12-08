import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { intakeHash } from '../external-intake/external-intake.validation';
import { AuditService } from '../users/audit.service';
import {
  directOrderLockKey,
  retryDirectOrderTransaction,
} from './sales-order-direct-operation';
import { sourceReferenceNormalizationCandidates } from './sales-order-source-reference';
import { SalesOrdersService } from './sales-orders.service';

export interface CustomerPoBuyerCommand {
  mode: 'create' | 'bind';
  companyId?: string;
  confirmedTaxId?: string;
  supportingAttachmentId?: string;
  reason?: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function operationKey(key?: string) {
  if (!key?.trim() || key.length > 160 || /[\x00-\x1f\x7f]/.test(key))
    throw new BadRequestException(
      'A valid Idempotency-Key (1–160 characters) is required',
    );
  return key.trim();
}

function command(input: CustomerPoBuyerCommand): CustomerPoBuyerCommand {
  if (
    !input ||
    !['create', 'bind'].includes(input.mode) ||
    Object.keys(input).some(
      (k) =>
        ![
          'mode',
          'companyId',
          'confirmedTaxId',
          'supportingAttachmentId',
          'reason',
        ].includes(k),
    ) ||
    (input.mode === 'bind'
      ? !UUID.test(input.companyId ?? '')
      : input.companyId !== undefined)
  )
    throw new BadRequestException(
      'Select an existing customer or create one from the reviewed buyer',
    );
  if (
    input.supportingAttachmentId !== undefined &&
    !UUID.test(input.supportingAttachmentId)
  )
    throw new BadRequestException('Invalid supporting attachment');
  for (const [value, max] of [
    [input.confirmedTaxId, 100],
    [input.reason, 2000],
  ] as const)
    if (
      value !== undefined &&
      (typeof value !== 'string' || !value.trim() || value.length > max)
    )
      throw new BadRequestException('Invalid confirmed tax ID or reason');
  return {
    ...input,
    ...(input.confirmedTaxId
      ? { confirmedTaxId: input.confirmedTaxId.trim() }
      : {}),
    ...(input.reason ? { reason: input.reason.trim() } : {}),
  };
}

@Injectable()
export class CustomerPoBuyerService {
  constructor(
    private readonly db: PrismaService,
    private readonly tenants: TenantContextService,
    private readonly attachments: AttachmentsService,
    private readonly companies: CompaniesService,
    private readonly orders: SalesOrdersService,
    private readonly audit: AuditService,
  ) {}

  private scope(id: string, actor: AuthUser) {
    if (actor.tenantId !== this.tenants.getTenantId() || !UUID.test(id))
      throw new NotFoundException('Sales order not found');
    if (
      !actor.permissions.includes('sales_order.manage') ||
      !actor.permissions.includes('sales_order.read')
    )
      throw new ForbiddenException();
    return actor.tenantId;
  }

  async uploadEvidence(
    id: string,
    file: Express.Multer.File,
    actor: AuthUser,
    key?: string,
  ) {
    const tenantId = this.scope(id, actor);
    const keyHash = intakeHash([
      'customer-po-buyer-evidence',
      operationKey(key),
    ]);
    if (!file?.buffer?.length)
      throw new BadRequestException('Supporting file is required');
    const contentHash = createHash('sha256').update(file.buffer).digest('hex');
    const assertUnmatched = async (tx: Prisma.TransactionClient) => {
      const order = await tx.salesOrder.findFirst({
        where: {
          id,
          tenantId,
          sourceType: 'customer_purchase_order',
          poBuyerKey: { not: null },
        },
      });
      if (!order)
        throw new NotFoundException('Reviewed customer order not found');
      if (order.companyId || order.status !== 'draft')
        throw new ConflictException(
          'Buyer evidence requires an unresolved draft',
        );
    };
    await assertUnmatched(this.db);
    return this.attachments.uploadBinary(
      {
        entityType: 'sales_order',
        entityId: id,
        category: 'other',
        notes: 'Customer PO buyer identification evidence',
      },
      file,
      actor,
      {
        keyHash,
        contentHash,
        requestHash: intakeHash([
          id,
          file.originalname,
          file.mimetype,
          contentHash,
        ]),
        authorizeInTransaction: assertUnmatched,
      },
    );
  }

  async resolve(
    id: string,
    input: CustomerPoBuyerCommand,
    actor: AuthUser,
    key?: string,
  ) {
    const tenantId = this.scope(id, actor);
    const body = command(input);
    const operationKeyHash = intakeHash([
      tenantId,
      id,
      actor.id,
      operationKey(key),
    ]);
    const requestHash = intakeHash(body);
    if (
      !actor.permissions.includes('companies.read') ||
      (body.mode === 'create' && !actor.permissions.includes('companies.write'))
    )
      throw new ForbiddenException();
    const write = async (tx: Prisma.TransactionClient) => {
      // Serialize against other bindings and any draft update. A stale draft
      // write sees the changed version through the existing aggregate guard.
      await tx.$queryRaw`SELECT id FROM sales_orders WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
      const order = await tx.salesOrder.findFirst({
        where: {
          tenantId,
          id,
          sourceType: 'customer_purchase_order',
          poBuyerKey: { not: null },
        },
      });
      if (!order || !order.poBuyerName)
        throw new NotFoundException('Reviewed customer order not found');
      if (order.companyId) {
        const company = await tx.crmCompany.findFirst({
          where: { id: order.companyId, tenantId },
        });
        if (!company || !CompaniesService.isVisibleTo(company, actor))
          throw new NotFoundException('Customer not found');
        const prior = order.poBuyerResolution as Record<string, string> | null;
        if (
          prior?.operationKeyHash !== operationKeyHash ||
          prior.requestHash !== requestHash
        )
          throw new ConflictException('Customer has already been resolved');
        return { orderId: id, companyId: order.companyId, mode: body.mode };
      }
      if (order.status !== 'draft')
        throw new ConflictException('Buyer resolution requires a draft');
      const originals = await tx.externalIntakeSource.findMany({
        where: {
          tenantId,
          preview: { kind: 'customer_po', status: 'applied' },
          attachment: {
            entityType: 'sales_order',
            entityId: id,
            uploadState: 'ready',
          },
        },
        select: { attachmentId: true, contentHash: true },
      });
      if (!originals.length)
        throw new ConflictException(
          'Complete the reviewed import and attach its originals first',
        );
      let taxId = order.poBuyerTaxId;
      let supportingHash: string | null = null;
      if (!taxId) {
        if (
          !body.confirmedTaxId ||
          !body.reason ||
          !body.supportingAttachmentId
        )
          throw new BadRequestException(
            'Supply a separate document, its exact buyer tax ID and the reason for this identification',
          );
        await tx.$queryRaw`SELECT id FROM attachments WHERE "tenantId"=${tenantId} AND id=${body.supportingAttachmentId}::uuid FOR UPDATE`;
        const attachment = await tx.attachment.findFirst({
          where: {
            id: body.supportingAttachmentId,
            tenantId,
            entityType: 'sales_order',
            entityId: id,
            uploadState: 'ready',
            piiErasureOperationId: null,
            retentionDeletionDigest: null,
          },
        });
        if (!attachment?.contentHash)
          throw new NotFoundException(
            'Verified supporting document not found on this order',
          );
        if (
          originals.some(
            (source) =>
              source.attachmentId === attachment.id ||
              source.contentHash === attachment.contentHash,
          )
        )
          throw new ConflictException(
            'Supporting evidence must be a separate document from the original PO',
          );
        await this.attachments.readVerifiedStoredIntakeSource(
          attachment.id,
          actor,
          { ...attachment, contentHash: attachment.contentHash },
          [{ entityType: 'sales_order', entityId: id }],
          tx,
        );
        supportingHash = attachment.contentHash;
        taxId = body.confirmedTaxId;
      } else if (
        body.supportingAttachmentId ||
        body.reason ||
        body.confirmedTaxId
      ) {
        throw new BadRequestException(
          'Use the exact tax ID already recorded on the PO',
        );
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${intakeHash(['buyer-tax', tenantId, taxId])},0))`;
      const reference = order.sourceReferenceNormalized!;
      let companyId: string;
      let name: string;
      if (body.mode === 'bind') {
        // The native importer owns this fence before taking FK locks on CRM.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${directOrderLockKey(tenantId, body.companyId!, reference)}))`;
        await tx.$queryRaw`SELECT id FROM crm_companies WHERE "tenantId"=${tenantId} AND id=${body.companyId}::uuid FOR NO KEY UPDATE`;
        const company = await tx.crmCompany.findFirst({
          where: {
            id: body.companyId,
            tenantId,
            isActive: true,
            roles: { some: { roleType: 'customer' } },
          },
        });
        if (!company || !CompaniesService.isVisibleTo(company, actor))
          throw new NotFoundException('Customer not found');
        if (company.taxId?.trim() !== taxId)
          throw new ConflictException(
            'Customer tax ID differs from the reviewed document',
          );
        companyId = company.id;
        name = company.displayName;
      } else {
        const existing = await tx.$queryRaw<
          Array<{ id: string }>
        >`SELECT id FROM crm_companies WHERE "tenantId"=${tenantId} AND btrim("taxId")=${taxId} LIMIT 1`;
        if (existing.length)
          throw new ConflictException(
            'A company with this tax ID already exists; review the matching customer',
          );
        const created = await this.companies.createCompanyInTransaction(
          {
            legalName: order.poBuyerName,
            displayName: order.poBuyerName,
            taxId,
            countryCode: '',
            city: '',
            manager: actor.displayName,
            roles: ['customer'],
            isActive: true,
          },
          tx,
        );
        companyId = created.company.id;
        name = created.company.displayName;
        await tx.crmCompany.update({
          where: { id: companyId },
          data: { managerUserId: actor.id },
        });
        await this.audit.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'company.created',
            entityType: 'company',
            entityId: companyId,
            entityLabel: name,
            detail: { sourceSalesOrderId: id, roles: ['customer'] },
          },
          randomUUID(),
          tx,
        );
      }
      // A newly created company is private to this transaction until commit.
      const duplicate = await tx.salesOrder.findFirst({
        where: {
          id: { not: id },
          tenantId,
          companyId,
          sourceType: 'customer_purchase_order',
          sourceReferenceNormalized: {
            in: sourceReferenceNormalizationCandidates(reference),
          },
        },
        select: { id: true },
      });
      if (duplicate)
        throw new ConflictException(
          'This customer already has a sales order for the PO reference',
        );
      const resolution = {
        mode: body.mode,
        actorId: actor.id,
        operationKeyHash,
        requestHash,
        taxId,
        supportingAttachmentId: body.supportingAttachmentId ?? null,
        supportingHash,
        reason: body.reason ?? null,
        resolvedAt: new Date().toISOString(),
      };
      await tx.salesOrder.update({
        where: { id },
        data: {
          companyId,
          customerCompanyName: name,
          poBuyerResolution: resolution,
          poBuyerEvidenceId: body.supportingAttachmentId ?? null,
        },
      });
      await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'sales_order.buyer_resolved',
          entityType: 'sales_order',
          entityId: id,
          entityLabel: order.orderNo,
          detail: {
            companyId,
            mode: body.mode,
            supportingAttachmentId: resolution.supportingAttachmentId,
            reason: resolution.reason,
          },
        },
        randomUUID(),
        tx,
      );
      return { orderId: id, companyId, mode: body.mode };
    };
    const result = await retryDirectOrderTransaction(() =>
      this.db.$transaction(write, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      }),
    );
    this.orders.publishCommittedReviewedSalesOrder();
    return result;
  }
}
