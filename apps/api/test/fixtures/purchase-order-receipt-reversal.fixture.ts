import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../../src/auth/auth.types';

/** Synthetic, disposable ownership graph. No runtime registration or real-record lookup. */
export async function createReceiptReversalFixture(prisma: PrismaClient, actor: AuthUser, entries: Array<{ quantity: string; tracksSerial?: boolean; tracksBatch?: boolean }> = [{ quantity: '2', tracksSerial: true, tracksBatch: true }]) {
  const tenantId = actor.tenantId;
  const supplierId = randomUUID();
  const groupId = randomUUID();
  const inquiryId = randomUUID();
  const offerId = randomUUID();
  const awardOperationId = randomUUID();
  const purchaseOrderId = randomUUID();
  const poNo = `PO-BUG230-${purchaseOrderId}`;
  await prisma.crmCompany.create({ data: { id: supplierId, tenantId, legalName: 'Disposable Receipt Supplier', displayName: 'Disposable Receipt Supplier' } });
  await prisma.procDemandGroup.create({ data: { id: groupId, tenantId, label: 'Disposable receipt demand', status: 'awarded' } });
  await prisma.procSupplierInquiry.create({ data: { id: inquiryId, tenantId, inquiryNo: `INQ-BUG230-${inquiryId}`, status: 'answered', supplierCompanyName: 'Disposable Receipt Supplier', supplierCompanyId: supplierId, demandGroupId: groupId, linkedOrderNo: '', responsibleUser: actor.displayName, requestedAt: new Date(), linesCount: entries.length } });
  await prisma.procSupplierOffer.create({ data: { id: offerId, tenantId, offerNo: `OFF-BUG230-${offerId}`, inquiryId, supplierInquiryId: inquiryId, supplierCompanyName: 'Disposable Receipt Supplier', status: 'selected', totalAmount: 'USD 20', currencyCode: 'USD', leadTimeDays: 1, linkedOrderNo: '', paymentTerms: 'Net 30', incoterm: 'EXW' } });
  await prisma.procDemandAwardOperation.create({ data: { id: awardOperationId, tenantId, demandGroupId: groupId, actorUserId: actor.id, operationKeyHash: randomUUID(), requestHash: randomUUID(), responseJson: {} } });
  await prisma.procPurchaseOrder.create({ data: { id: purchaseOrderId, tenantId, poNo, status: 'draft', supplierCompanyName: 'Disposable Receipt Supplier', responsibleUser: actor.displayName, linkedOrderNo: '', totalAmount: 'USD 20', etaDate: '', paymentTerms: 'Net 30', incoterm: 'EXW', nextAction: 'Send supplier commitment.', sourceOfferId: offerId, supplierCompanyId: supplierId, sourceDemandGroupId: groupId, linesJson: [], linkedSalesOrderJson: {}, sourceOfferJson: { id: offerId }, linkedShipmentsJson: [], timelineJson: [] } });
  const lines = [];
  for (const entry of entries) {
    const productId = randomUUID();
    const itemId = randomUUID();
    const offerLineId = randomUUID();
    const awardId = randomUUID();
    const lineId = randomUUID();
    const sku = `BUG230-${productId}`;
    await prisma.catalogProduct.create({ data: { id: productId, tenantId, internalCode: sku, defaultName: 'Disposable Receipt Product', baseUomCode: 'pcs', tracksSerial: entry.tracksSerial ?? false, tracksBatch: entry.tracksBatch ?? false } });
    await prisma.procDemandGroupItem.create({ data: { id: itemId, demandGroupId: groupId, productId, sku, description: 'Disposable Receipt Product', needQty: entry.quantity, awardedQty: entry.quantity, uom: 'pcs' } });
    await prisma.procSupplierOfferLine.create({ data: { id: offerLineId, offerId, demandItemId: itemId, productId, sku, description: 'Disposable Receipt Product', unitPrice: '10', currency: 'USD' } });
    await prisma.procDemandAward.create({ data: { id: awardId, tenantId, operationId: awardOperationId, demandGroupId: groupId, demandItemId: itemId, offerId, offerLineId, quantity: entry.quantity, unitPrice: '10', currency: 'USD', baseCurrency: 'USD', supplierName: 'Disposable Receipt Supplier', createdByUserId: actor.id } });
    await prisma.procPurchaseOrderLine.create({ data: { id: lineId, tenantId, purchaseOrderId, demandAwardId: awardId, demandItemId: itemId, sourceOfferLineId: offerLineId, productId, description: 'Disposable Receipt Product', quantity: entry.quantity, uom: 'pcs', unitCost: '10', currencyCode: 'USD', lineTotal: '20', sourceEvidenceJson: { synthetic: true } } });
    lines.push({ id: lineId, productId, sku, quantity: entry.quantity });
  }
  return { purchaseOrderId, poNo, supplierId, groupId, lines };
}

export async function cleanupReceiptReversalFixtures(prisma: PrismaClient, tenantId: string): Promise<void> {
  const groups = await prisma.procDemandGroup.findMany({ where: { tenantId }, select: { id: true } });
  await prisma.procPurchaseOrderReceiptReversal.deleteMany({ where: { tenantId } });
  await prisma.procPurchaseOrderReceiptImport.deleteMany({ where: { tenantId } });
  await prisma.logInventoryMovement.deleteMany({ where: { tenantId } });
  await prisma.logInventoryAllocation.deleteMany({ where: { tenantId } });
  await prisma.logShipmentOperation.deleteMany({ where: { tenantId } });
  await prisma.attachment.deleteMany({ where: { tenantId } });
  await prisma.procPurchaseOrderCommunication.deleteMany({ where: { tenantId } });
  await prisma.finBalanceEntry.deleteMany({ where: { tenantId } });
  await prisma.taskEvent.deleteMany({ where: { tenantId } });
  await prisma.task.deleteMany({ where: { tenantId } });
  await prisma.procPurchaseOrderLine.deleteMany({ where: { tenantId } });
  await prisma.procPurchaseOrderOperation.deleteMany({ where: { tenantId } });
  await prisma.procPurchaseOrder.deleteMany({ where: { tenantId } });
  await prisma.procDemandAward.deleteMany({ where: { tenantId } });
  await prisma.procDemandAwardOperation.deleteMany({ where: { tenantId } });
  await prisma.procSupplierOfferLine.deleteMany({ where: { offer: { tenantId } } });
  await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
  await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
  await prisma.procDemandGroupItem.deleteMany({ where: { demandGroupId: { in: groups.map((group) => group.id) } } });
  await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
  await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
  await prisma.catalogProduct.deleteMany({ where: { tenantId } });
  await prisma.salesOrder.deleteMany({ where: { tenantId } });
  await prisma.crmCompany.deleteMany({ where: { tenantId } });
  await prisma.authUser.deleteMany({ where: { tenantId } });
  await prisma.authRole.deleteMany({ where: { tenantId } });
}
