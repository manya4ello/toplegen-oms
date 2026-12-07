import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';

type Tx = Prisma.TransactionClient;
type Scope = { id: string; kind: string; value: string };
type Decision = { id: string; scopeId: string; revision: number; outcome: string;
  validFrom: Date; validUntil: Date | null; reviewDueAt: Date | null };
type Product = { id: string; categoryName: string | null };
type Assessment = { scopeId: string; scopeKind: string; scopeValue: string; productId: string | null;
  decisionId: string | null; revision: number | null; result: string };

export type PurchasingQualification = {
  subjectId: string; action: string; supplierCompanyId: string | null; productIds: (string | null)[];
  recordExistingFact?: boolean;
};

export const qualificationUuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function lockQualifications(tx: Tx, tenantId: string, write: boolean) {
  const key = 'supplier-qualification:' + tenantId;
  if (write) await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
  else await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtext(${key}))`);
}

export function assessSupplier(scopes: Scope[], decisions: Decision[], products: (Product | null)[],
  supplierId: string | null, now: Date): Assessment[] {
  const checks: Assessment[] = [];
  for (const product of products) {
    for (const scope of scopes) {
      const unknownProduct = scope.kind !== 'all' && (!product || (scope.kind === 'category' && !product.categoryName?.trim()));
      const applies = scope.kind === 'all'
        || (scope.kind === 'product' && scope.value === product?.id)
        || (scope.kind === 'category' && scope.value === product?.categoryName?.trim().toLowerCase());
      if (!applies && !unknownProduct) continue;
      // Most recent effective revision supersedes earlier decisions; expiry never resurrects an old approval.
      const decision = decisions.filter((item) => item.scopeId === scope.id && item.validFrom <= now)
        .reduce<Decision | null>((latest, item) => !latest || item.revision > latest.revision ? item : latest, null);
      let result = decision?.outcome ?? 'not_evaluated';
      if (unknownProduct) result = 'product_unverified';
      else if (!supplierId) result = 'supplier_unverified';
      else if (decision?.validUntil && decision.validUntil <= now) result = 'expired';
      checks.push({ scopeId: scope.id, scopeKind: scope.kind, scopeValue: scope.value, productId: product?.id ?? null,
        decisionId: decision?.id ?? null, revision: decision?.revision ?? null, result });
    }
  }
  return checks;
}

export type ComparisonQualification = { allowed: boolean; reason: string };

/** Retained POs can name the requested SKU even when the reviewed offer names a substitute. */
export function qualificationProducts(reviewed: string | null | undefined, ordered: string | null | undefined): (string | null)[] {
  return reviewed && ordered && reviewed !== ordered ? [reviewed, ordered] : [reviewed ?? ordered ?? null];
}

export async function previewQualifications(tx: Tx, tenantId: string, lines: {
  id: string; supplierCompanyId: string | null; productIds: (string | null)[];
}[]) {
  const result = new Map<string, ComparisonQualification>();
  if (!lines.length) return result;
  const scopes = await tx.procSupplierQualificationScope.findMany({ where: { tenantId, enabled: true } });
  if (!scopes.length) return result;
  const ids = (values: (string | null)[]) => [...new Set(values.filter((id): id is string => !!id && qualificationUuid.test(id)))];
  const [products, decisions] = await Promise.all([
    tx.catalogProduct.findMany({ where: { tenantId, id: { in: ids(lines.flatMap((line) => line.productIds)) } },
      select: { id: true, categoryName: true } }),
    tx.procSupplierQualificationDecision.findMany({ where: { tenantId,
      supplierCompanyId: { in: ids(lines.map((line) => line.supplierCompanyId)) }, scopeId: { in: scopes.map((scope) => scope.id) } } }),
  ]);
  const productsById = new Map(products.map((product) => [product.id, product]));
  const decisionsBySupplier = new Map<string, Decision[]>();
  for (const decision of decisions) {
    const history = decisionsBySupplier.get(decision.supplierCompanyId) ?? [];
    history.push(decision);
    decisionsBySupplier.set(decision.supplierCompanyId, history);
  }
  const now = new Date();
  for (const line of lines) {
    const checks = assessSupplier(scopes, decisionsBySupplier.get(line.supplierCompanyId ?? '') ?? [],
      line.productIds.map((id) => productsById.get(id ?? '') ?? null), line.supplierCompanyId, now);
    if (!checks.length) continue;
    const denied = checks.find((check) => !['approved', 'exception'].includes(check.result));
    result.set(line.id, { allowed: !denied, reason: denied?.result ??
      (checks.some((check) => check.result === 'exception') ? 'exception' : 'approved') });
  }
  return result;
}

export async function checkPurchasingQualification(tx: Tx, actor: AuthUser, command: PurchasingQualification) {
  const tenantId = actor.tenantId;
  await lockQualifications(tx, tenantId, false);
  const scopes = await tx.procSupplierQualificationScope.findMany({ where: { tenantId, enabled: true } });
  if (!scopes.length) return;
  const ids = [...new Set(command.productIds.length ? command.productIds : [null])];
  const realIds = ids.filter((id): id is string => !!id && qualificationUuid.test(id));
  const [products, decisions] = await Promise.all([
    tx.catalogProduct.findMany({ where: { tenantId, id: { in: realIds } }, select: { id: true, categoryName: true } }),
    command.supplierCompanyId ? tx.procSupplierQualificationDecision.findMany({ where: {
      tenantId, supplierCompanyId: command.supplierCompanyId, scopeId: { in: scopes.map((scope) => scope.id) },
    } }) : [],
  ]);
  const byId = new Map(products.map((product) => [product.id,product]));
  const checks = assessSupplier(scopes, decisions, ids.map((id) => (id && byId.get(id)) || null),
    command.supplierCompanyId, new Date());
  if (!checks.length) return;
  const denied = checks.find((check) => !['approved','exception'].includes(check.result));
  if (denied && !command.recordExistingFact) throw new ConflictException({ code: 'SUPPLIER_QUALIFICATION_REQUIRED',
    message: 'Supplier approval is required for this purchase', supplierCompanyId: command.supplierCompanyId,
    scopeKind: denied.scopeKind, scopeValue: denied.scopeValue, reason: denied.result });
  await tx.procSupplierQualificationCheck.create({ data: { tenantId, subjectId: command.subjectId,
    action: command.action, supplierCompanyId: command.supplierCompanyId, actorId: actor.id,
    evidenceJson: checks as Prisma.InputJsonValue } });
}

type Po = { id: string; supplierCompanyId: string | null; sourceOfferId: string | null;
  sourceOfferJson?: Prisma.JsonValue; linesJson: Prisma.JsonValue };

function jsonObject(value: Prisma.JsonValue | undefined): Prisma.JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function jsonUuid(value: Prisma.JsonValue | undefined): string | null {
  return typeof value === 'string' && qualificationUuid.test(value) ? value.toLowerCase() : null;
}

/** Legacy offers may have only a display name. Never infer the supplier from that text. */
export async function qualificationSupplierForOffer(tx: Tx, tenantId: string, offerId: string | null) {
  if (!offerId) return null;
  const offer = await tx.procSupplierOffer.findFirst({ where: { id: offerId, tenantId },
    select: { inquiryId: true, supplierInquiryId: true } });
  if (!offer) return null;
  const inquiry = await tx.procSupplierInquiry.findFirst({ where: { tenantId, id: offer.supplierInquiryId ?? offer.inquiryId },
    select: { supplierCompanyId: true } });
  return inquiry?.supplierCompanyId ?? null;
}

export async function checkPurchaseOrder(tx: Tx, po: Po, actor: AuthUser, action: string, recordExistingFact = false) {
  // Avoid reading legacy rows when qualification is not in use; retain the
  // shared lock through commit so activation cannot race the last unchecked issue.
  await lockQualifications(tx, actor.tenantId, false);
  if (!await tx.procSupplierQualificationScope.findFirst({ where: { tenantId: actor.tenantId, enabled: true },
    select: { id: true } })) return;
  const lines = await tx.procPurchaseOrderLine.findMany({ where: { tenantId: actor.tenantId, purchaseOrderId: po.id },
    select: { id: true, productId: true, sourceOfferLine: { select: { alternativeProductId: true, productId: true } } } });
  const supplier = po.supplierCompanyId ?? await qualificationSupplierForOffer(tx, actor.tenantId, po.sourceOfferId);
  const products = lines.flatMap(item => qualificationProducts(
    item.sourceOfferLine?.alternativeProductId ?? item.sourceOfferLine?.productId, item.productId));
  const normalizedIds = new Set(lines.map(line => line.id));
  const snapshots = Array.isArray(po.linesJson) ? po.linesJson.map(jsonObject) : [];
  const snapshotOfferLineIds = snapshots.flatMap(line => {
    const id = normalizedIds.has(jsonUuid(line?.id) ?? '') ? null : jsonUuid(line?.sourceOfferLineId);
    return id ? [id] : [];
  });
  const sources = jsonObject(po.sourceOfferJson)?.sources;
  const sourceOfferIds = [po.sourceOfferId, ...(Array.isArray(sources) ? sources.map(source => jsonUuid(jsonObject(source)?.id)) : [])]
    .filter((id): id is string => id !== null);
  const reviewedLines = snapshotOfferLineIds.length && sourceOfferIds.length ? await tx.procSupplierOfferLine.findMany({
    where: { id: { in: snapshotOfferLineIds }, offerId: { in: sourceOfferIds }, offer: { tenantId: actor.tenantId } },
    select: { id: true, alternativeProductId: true, productId: true },
  }) : [];
  const reviewedProducts = new Map(reviewedLines.map(line => [line.id, line.alternativeProductId ?? jsonUuid(line.productId)]));
  // Some retained orders have normalized rows for only part of the original document.
  for (const line of snapshots) {
    if (!line || line.isSubstitution) {
      products.push(null);
    } else if (line.sourceOfferLineId != null && !normalizedIds.has(jsonUuid(line.id) ?? '')) {
      const reviewed = reviewedProducts.get(jsonUuid(line.sourceOfferLineId) ?? '');
      if (reviewed) products.push(...qualificationProducts(reviewed, jsonUuid(line.productId)));
      else products.push(null);
    } else if (typeof line.productId === 'string') {
      products.push(line.productId.toLowerCase());
    } else if (!normalizedIds.has(jsonUuid(line.id) ?? '')) {
      products.push(null);
    }
  }
  if (!lines.length && po.sourceOfferId) {
    const offerLines = await tx.procSupplierOfferLine.findMany({ where: { offerId: po.sourceOfferId,
      offer: { tenantId: actor.tenantId } }, select: { productId: true, alternativeProductId: true } });
    for (const line of offerLines) products.push(line.alternativeProductId ?? line.productId);
  }
  await checkPurchasingQualification(tx, actor, { subjectId: po.id, action, supplierCompanyId: supplier,
    productIds: products,
    recordExistingFact });
}
