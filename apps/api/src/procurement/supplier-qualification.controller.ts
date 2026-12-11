import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { lockQualifications, qualificationUuid } from './supplier-qualification';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

const bad = (message: string) => new BadRequestException({ code: 'QUALIFICATION_INPUT_INVALID', message });
function textField(value: unknown, name: string, max = 1600) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw bad('Invalid ' + name);
  return value.trim();
}
function dateField(value: unknown, name: string) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) throw bad('Invalid ' + name);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw bad('Invalid ' + name);
  return date;
}
function revision(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw bad('Expected revision is required');
  return value;
}

@Controller('procurement/supplier-qualifications')
@UseGuards(AuthGuard, PermissionsGuard)
export class SupplierQualificationController {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  private async supplier(tx: Prisma.TransactionClient, id: string, tenantId: string) {
    if (!qualificationUuid.test(id) || !await tx.crmCompany.findFirst({ where: { tenantId, id,
      roles: { some: { roleType: 'supplier' } } }, select: { id: true } })) {
      throw new NotFoundException('Supplier not found');
    }
  }

  @Get(':supplierId')
  @RequirePermissions('purchase_order.read')
  async workspace(@Param('supplierId') supplierId: string, @CurrentUser() actor: AuthUser) {
    const tenantId = actor.tenantId;
    await this.supplier(this.db, supplierId, tenantId);
    const [scopes,decisions,checks] = await Promise.all([
      this.db.procSupplierQualificationScope.findMany({ where: { tenantId }, orderBy: [{kind:'asc'}, {value:'asc'}] }),
      this.db.procSupplierQualificationDecision.findMany({ where: { tenantId, supplierCompanyId: supplierId },
        orderBy: [{scopeId:'asc'}, {revision:'desc'}] }),
      this.db.procSupplierQualificationCheck.findMany({ where: { tenantId, supplierCompanyId: supplierId },
        orderBy: {createdAt:'desc'}, take: 30 }),
    ]);
    const [products, people, categoryRows] = await Promise.all([
      this.db.catalogProduct.findMany({ where: { tenantId, id: { in: scopes.filter((s) => s.kind === 'product').map((s) => s.value) } },
        select: { id: true, defaultName: true } }),
      this.db.authUser.findMany({ where: { tenantId, id: { in: [...new Set(decisions.map((d) => d.actorId))] } },
        select: { id: true, displayName: true } }),
      actor.permissions.includes('settings.manage') ? this.db.catalogProduct.groupBy({
        by: ['categoryName'], where: { tenantId, categoryName: { not: null } }, orderBy: { categoryName: 'asc' },
      }) : [],
    ]);
    const productNames = new Map(products.map((p) => [p.id, p.defaultName]));
    const names = new Map(people.map((p) => [p.id, p.displayName]));
    const categories = categoryRows.flatMap(row => row.categoryName?.trim() ? [row.categoryName] : []);
    return { categories, scopes: scopes.map((scope) => ({ ...scope, label: productNames.get(scope.value) ?? scope.value })),
      decisions: decisions.map((decision) => ({ ...decision, actorName: names.get(decision.actorId) ?? decision.actorId })), checks };
  }

  @Post('scopes')
  @RequirePermissions('settings.manage')
  async setScope(@Body() input: Record<string,unknown>, @CurrentUser() actor: AuthUser) {
    const { kind, enabled } = input ?? {};
    if (kind !== 'all' && kind !== 'category' && kind !== 'product') throw bad('Choose the purchasing scope');
    if (typeof enabled !== 'boolean') throw bad('Scope activation must be explicit');
    const value = kind === 'all' ? '' : textField(input.value, 'scope', 200).toLowerCase();
    const previous = revision(input.expectedRevision);
    const reason = textField(input.reason, 'reason');
    const tenantId = actor.tenantId;
    const result = await this.db.$transaction(async (tx) => {
      await lockQualifications(tx, tenantId, true);
      const existing = await tx.procSupplierQualificationScope.findFirst({ where: { tenantId, kind, value } });
      if (previous !== (existing?.revision ?? 0)) throw new ConflictException('Scope changed; reload before updating');
      if (kind === 'product' && (!qualificationUuid.test(value) || !await tx.catalogProduct.findFirst({
        where: { tenantId, id: value }, select: { id: true } }))) throw bad('Product does not exist in this company');
      if (kind === 'category' && enabled && !await tx.catalogProduct.findFirst({
        where: { tenantId, categoryName: { equals: value, mode: 'insensitive' } }, select: { id: true } })) {
        throw bad('Select an existing product category');
      }
      const data = { actorId: actor.id, enabled, revision: previous + 1 };
      const scope = existing ? await tx.procSupplierQualificationScope.update({ where: { id: existing.id, tenantId }, data })
        : await tx.procSupplierQualificationScope.create({ data: { ...data, tenantId, kind, value } });
      const event = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
        entityType: 'supplier_qualification_scope', entityId: scope.id, entityLabel: value || 'all',
        action: 'supplier_qualification.scope_changed', detail: { enabled, previousEnabled: existing?.enabled ?? false,
          reason, revision: scope.revision, kind, value } }, randomUUID(), tx);
      return { scope, event };
    });
    this.audit.rememberEvent(result.event);
    return result.scope;
  }

  @Post(':supplierId/decisions')
  @RequirePermissions('compliance.manage')
  async recordDecision(@Param('supplierId') supplierCompanyId: string, @Body() input: Record<string,unknown>, @CurrentUser() actor: AuthUser) {
    const tenantId = actor.tenantId;
    const scopeId = textField(input?.scopeId, 'scope ID', 36);
    if (!qualificationUuid.test(scopeId)) throw bad('Invalid scope ID');
    const previous = revision(input.expectedRevision);
    const outcome = input.outcome;
    if (outcome !== 'approved' && outcome !== 'blocked' && outcome !== 'exception') throw bad('Invalid qualification decision');
    const criteria = textField(input.criteria, 'criteria'), evidence = textField(input.evidence,'evidence');
    const reason = textField(input.reason,'reason');
    const validFrom = dateField(input.validFrom,'validFrom') ?? new Date();
    const validUntil = dateField(input.validUntil,'validUntil'), reviewDueAt = dateField(input.reviewDueAt,'reviewDueAt');
    if (outcome === 'approved' && !validUntil && !reviewDueAt) throw bad('Choose the next review or expiry date');
    if ((validUntil && validUntil <= validFrom) || (outcome === 'exception' && !validUntil)
      || (reviewDueAt && reviewDueAt < validFrom)) throw bad('Check the validity and review dates');
    return this.db.$transaction(async (tx) => {
      await lockQualifications(tx, tenantId, true);
      await this.supplier(tx, supplierCompanyId, tenantId);
      const scope = await tx.procSupplierQualificationScope.findFirst({ where: { tenantId, id: scopeId } });
      if (!scope) throw new NotFoundException('Scope not found');
      const latest = await tx.procSupplierQualificationDecision.findFirst({ where: { tenantId, supplierCompanyId, scopeId },
        orderBy: { revision: 'desc' }, select: { revision: true } });
      if (previous !== (latest?.revision ?? 0)) throw new ConflictException('Supplier evaluation changed; reload before saving');
      return tx.procSupplierQualificationDecision.create({ data: { tenantId, supplierCompanyId, scopeId,
        revision: previous+1, outcome, criteria, evidence, reason, validFrom, validUntil, reviewDueAt, actorId: actor.id } });
    });
  }
}
