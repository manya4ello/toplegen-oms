import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';

type Parties = { supplierCompanyId?: string | null; customerCompanyId?: string | null };
export type TradeContractInput = { contractId: string; shipmentIds?: string[] };
export type TradeContractChange = TradeContractInput & { expectedUpdatedAt: string };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const contractSelect = { id: true, number: true, contractNo: true, kind: true, companyId: true, status: true } as const;
export const shipmentSelect = { id: true, shipmentNo: true, status: true } as const;

export function linkUuid(value: unknown, field: string) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new BadRequestException(field + ' must be a UUID');
  return value.toLowerCase();
}

export function normalizeTradeContract(input: { contractId?: unknown; shipmentIds?: unknown }): TradeContractInput | undefined {
  if (input.contractId === undefined && input.shipmentIds === undefined) return undefined;
  const contractId = linkUuid(input.contractId, 'contractId');
  if (input.shipmentIds === undefined) return { contractId };
  if (!Array.isArray(input.shipmentIds)) throw new BadRequestException('shipmentIds must be an array of shipment UUIDs');
  const shipmentIds = [...new Set(input.shipmentIds.map(id => linkUuid(id, 'shipmentId')))].sort();
  return { contractId, shipmentIds };
}

export function visibleContract(actor: AuthUser): Prisma.CrmContractWhereInput {
  return { tenantId: actor.tenantId, company: { tenantId: actor.tenantId, ...companyVisibilityWhere(actor) } };
}

export function eligibleContracts(actor: AuthUser, parties: Parties): Prisma.CrmContractWhereInput {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const sides: Prisma.CrmContractWhereInput[] = [];
  if (parties.customerCompanyId) sides.push({ kind: 'sales', companyId: parties.customerCompanyId });
  if (parties.supplierCompanyId) sides.push({ kind: 'purchase', companyId: parties.supplierCompanyId });
  return { ...visibleContract(actor), status: 'active', AND: [
    { OR: sides }, { OR: [{ validFrom: null }, { validFrom: { lte: today } }] },
    { OR: [{ validUntil: null }, { validUntil: { gte: today } }] },
  ] };
}

// Older shipments retain a source order snapshot or document number. Every available
// identifier must resolve to the same tenant-owned order, including on mixed-era rows.
export async function eligibleShipments(tx: Prisma.TransactionClient, tenantId: string,
  contract: { kind: string; companyId: string }, scope: { ids: string[] } | { limit: number; offset: number }) {
  const sales = contract.kind === 'sales';
  const orders = sales ? Prisma.sql`sales_orders` : Prisma.sql`proc_purchase_orders`;
  const company = sales ? Prisma.sql`o."companyId"` : Prisma.sql`o."supplierCompanyId"`;
  const number = sales ? Prisma.sql`o."orderNo"` : Prisma.sql`o."poNo"`;
  const source = sales ? Prisma.sql`s."sourceSalesOrderId"` : Prisma.sql`s."sourcePurchaseOrderId"`;
  const legacyNumber = sales ? Prisma.sql`s."linkedSalesOrderNo"` : Prisma.sql`s."linkedPurchaseOrderNo"`;
  const snapshot = sales ? Prisma.sql`s."linkedSalesOrderJson"` : Prisma.sql`s."linkedPurchaseOrderJson"`;
  const snapshotNumber = sales ? 'orderNo' : 'poNo';
  const direction = sales
    ? Prisma.sql`(s.direction = 'outgoing' OR (s.direction = 'legacy' AND s."sourcePurchaseOrderId" IS NULL
      AND NULLIF(s."linkedPurchaseOrderNo", '') IS NULL AND s."linkedPurchaseOrderJson"->>'id' IS NULL))`
    : Prisma.sql`s.direction IN ('incoming', 'legacy')`;
  const selected = 'ids' in scope ? Prisma.sql`AND s.id IN (${Prisma.join(scope.ids.map(id => Prisma.sql`${id}::uuid`))})` : Prisma.empty;
  const paging = 'limit' in scope ? Prisma.sql`LIMIT ${scope.limit} OFFSET ${scope.offset}` : Prisma.empty;
  return tx.$queryRaw<{ id: string; shipmentNo: string; status: string }[]>(Prisma.sql`
    SELECT s.id, s."shipmentNo", s.status FROM log_shipments s
    JOIN ${orders} o ON o."tenantId" = s."tenantId" AND (
      ${source} = o.id OR LOWER(${snapshot}->>'id') = o.id::text
      OR ${legacyNumber} = ${number} OR ${snapshot}->>${snapshotNumber} = ${number}
    )
    WHERE s."tenantId" = ${tenantId} AND ${company} = ${contract.companyId}::uuid AND ${direction}
      AND (${source} IS NULL OR ${source} = o.id)
      AND (${snapshot}->>'id' IS NULL OR LOWER(${snapshot}->>'id') = o.id::text)
      AND (NULLIF(${legacyNumber}, '') IS NULL OR ${legacyNumber} = ${number})
      AND (NULLIF(${snapshot}->>${snapshotNumber}, '') IS NULL OR ${snapshot}->>${snapshotNumber} = ${number})
      ${selected}
    ORDER BY s."shipmentNo", s.id ${paging}`);
}

export async function lockTradeContract(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM crm_contracts WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid FOR UPDATE`);
}

export function contractAcceptsLinks(contract: { status: string; validFrom: Date | null; validUntil: Date | null }) {
  const today = new Date().toISOString().slice(0, 10);
  return contract.status === 'active' && (!contract.validFrom || contract.validFrom.toISOString().slice(0, 10) <= today)
    && (!contract.validUntil || contract.validUntil.toISOString().slice(0, 10) >= today);
}

export async function validateTradeContract(tx: Prisma.TransactionClient, actor: AuthUser, parties: Parties, link: TradeContractInput) {
  if (!actor.permissions.includes('companies.read')) throw new ForbiddenException('Contract read permission required');
  if (link.shipmentIds?.length && !actor.permissions.includes('shipment.read')) throw new ForbiddenException('Shipment read permission required');
  await lockTradeContract(tx, actor.tenantId, link.contractId);
  const contract = await tx.crmContract.findFirst({ where: { ...visibleContract(actor), id: link.contractId }, select: {
    ...contractSelect, validFrom: true, validUntil: true,
  } });
  if (!contract) throw new NotFoundException('Contract not found');
  if (!contractAcceptsLinks(contract)) {
    throw new ConflictException('Choose an active contract within its validity dates');
  }
  const companyId = contract.kind === 'sales' ? parties.customerCompanyId : parties.supplierCompanyId;
  if (!companyId || contract.companyId !== companyId) throw new ConflictException('Contract company must match the trade party on the same side');
  if (link.shipmentIds?.length) {
    const shipments = await eligibleShipments(tx, actor.tenantId, contract, { ids: link.shipmentIds });
    if (shipments.length !== link.shipmentIds.length) throw new BadRequestException('Select shipments for the same contract party and side');
  }
}

export async function insertTradeShipmentLinks(tx: Prisma.TransactionClient, tenantId: string, tradeId: string, shipmentIds?: string[]) {
  if (shipmentIds?.length) await tx.directTradeShipmentLink.createMany({
    data: shipmentIds.map(shipmentId => ({ tenantId, tradeId, shipmentId })), skipDuplicates: true,
  });
}
