import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service';
import {
  mapICountClientToCompany, mapICountItemToProduct, mapICountSupplierToCompany,
  mergeICountClientIntoCompany, mergeICountItemIntoProduct,
} from '../icount/icount.mapper';
import type { ICountClient, ICountItem, ICountSupplier } from '../icount/icount.types';

type Outcome = 'created' | 'updated' | 'skipped' | 'conflict';
type CompanySource = { role: 'customer'; row: ICountClient } | { role: 'supplier'; row: ICountSupplier };

// Lock even a missing identity. Two external IDs may also try to claim the same
// local tax number or SKU, so serialize these short transactions by tenant and table.
async function lockImports(tx: Prisma.TransactionClient, tenantId: string, table: 'company' | 'product') {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'icount-import-' + table}), hashtext(${tenantId}))`;
}

function sourceId(id: unknown): string | null {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id);
  return typeof id === 'string' && id.trim().length > 0 ? id : null;
}

export async function upsertICountCompany(db: PrismaService, tenantId: string, source: CompanySource): Promise<Outcome> {
  const id = sourceId(source.role === 'customer' ? source.row.client_id : source.row.supplier_id);
  if (!id) return 'conflict';
  const externalId = source.role === 'customer' ? id : `sup_${id}`;
  const identity = { tenantId, externalSource: 'icount', externalId };
  const data = source.role === 'customer'
    ? mapICountClientToCompany(source.row, tenantId)
    : mapICountSupplierToCompany(source.row, tenantId);
  return db.$transaction(async tx => {
    await lockImports(tx, tenantId, 'company');
    let current = await tx.crmCompany.findFirst({ where: identity });
    if (!current && data.taxId) {
      const matches = await tx.crmCompany.findMany({ where: { tenantId, taxId: data.taxId }, take: 2 });
      if (matches.length > 1 || matches[0]?.externalSource != null || matches[0]?.externalId != null) return 'conflict';
      current = matches[0] ?? null;
    }
    // INSERT ... ON CONFLICT DO NOTHING also covers writers outside this importer.
    if (!current) {
      const inserted = await tx.crmCompany.createMany({ data: { ...data, externalId }, skipDuplicates: true });
      if (!inserted.count) {
        current = await tx.crmCompany.findFirst({ where: identity });
        if (!current) return 'conflict';
      }
    }
    if (current) {
      if (current.locallyModified) return 'skipped';
      const changes = source.role === 'customer'
        ? mergeICountClientIntoCompany(current, source.row)
        : { externalSyncedAt: new Date() };
      const result = await tx.crmCompany.updateMany({
        where: { tenantId, id: current.id, updatedAt: current.updatedAt, locallyModified: false,
          externalSource: current.externalSource, externalId: current.externalId },
        data: { ...changes, externalSource: 'icount', externalId },
      });
      if (!result.count) return 'conflict';
    }
    const role = { companyId: current?.id ?? data.id, roleType: source.role };
    await tx.crmCompanyRole.upsert({ where: { companyId_roleType: role }, create: role, update: {} });
    return current ? 'updated' : 'created';
  });
}

export async function upsertICountProduct(db: PrismaService, tenantId: string, item: ICountItem): Promise<Outcome> {
  const externalId = sourceId(item.item_id);
  if (!externalId) return 'conflict';
  const identity = { tenantId, externalSource: 'icount', externalId };
  return db.$transaction<Outcome>(async tx => {
    await lockImports(tx, tenantId, 'product');
    let current = await tx.catalogProduct.findFirst({ where: identity });
    if (!current && item.sku) {
      current = await tx.catalogProduct.findFirst({ where: { tenantId, internalCode: item.sku } });
      if (current?.externalSource != null || current?.externalId != null) return 'conflict';
    }
    if (!current) {
      const inserted = await tx.catalogProduct.createMany({
        data: { ...mapICountItemToProduct(item, tenantId), externalId }, skipDuplicates: true,
      });
      if (inserted.count) return 'created';
      current = await tx.catalogProduct.findFirst({ where: identity });
      if (!current) return 'conflict';
    }
    if (current.locallyModified) return 'skipped';
    const result = await tx.catalogProduct.updateMany({
      where: { tenantId, id: current.id, updatedAt: current.updatedAt, locallyModified: false,
        externalSource: current.externalSource, externalId: current.externalId },
      data: { ...mergeICountItemIntoProduct(current, item), externalSource: 'icount', externalId },
    });
    return result.count ? 'updated' : 'conflict';
  }).catch((error: unknown) => {
    // A native catalog write can claim the SKU even after the importer read its
    // bound row. Let PostgreSQL roll back the row before reporting the conflict.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target) && target.length === 1 && target[0] === 'internalCode') return 'conflict';
    }
    throw error;
  });
}
