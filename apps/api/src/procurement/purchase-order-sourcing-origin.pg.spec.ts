import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { AuditService } from '../users/audit.service';

// Root must explicitly admit this required suite; missing configuration fails closed.
// No generated origin field is referenced before the additive U4 migration exists.
describe('FEAT136 U4 native PO sourcing PostgreSQL checkpoint', () => {
  jest.setTimeout(30_000);
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u4-checkpoint',
    displayName: 'U4 checkpoint',
    roles: [],
    permissions: ['purchase_order.read', 'purchase_order.write'],
  };
  const savedEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
  };
  const tenant = new TenantContextService();
  const scoped = <T,>(fn: () => Promise<T>) => tenant.run(tenantId, fn);
  let prisma: PrismaService;
  let connected = false;

  beforeAll(async () => {
    if (
      process.env.FEAT136_PO_SOURCING_PG_TESTS !== 'true' ||
      !process.env.TEST_POSTGRES_URL
    ) {
      throw new Error(
        'Requires FEAT136_PO_SOURCING_PG_TESTS=true and disposable TEST_POSTGRES_URL',
      );
    }
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenant);
    connected = await prisma.connectIfConfigured();
    expect(connected).toBe(true);
    await scoped(() =>
      prisma.authUser.create({
        data: {
          id: actor.id,
          tenantId,
          login: actor.login,
          email: 'u4-checkpoint@example.test',
          displayName: actor.displayName,
          rolesJson: [],
          permissionsJson: actor.permissions,
        },
      }),
    );
  });

  afterAll(async () => {
    try {
      if (connected)
        await scoped(async () => {
          await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
          await prisma.docLinkedDocument.deleteMany({ where: { tenantId } });
          await prisma.procPurchaseOrderLine.deleteMany({
            where: { tenantId },
          });
          await prisma.procPurchaseOrder.deleteMany({ where: { tenantId } });
          await prisma.crmCompany.deleteMany({ where: { tenantId } });
          await prisma.authUser.deleteMany({ where: { tenantId } });
        });
    } finally {
      if (prisma) await prisma.$disconnect();
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('persists an external native PO and unmatched line with all four sourcing IDs NULL', async () =>
    scoped(async () => {
      const poId = randomUUID();
      const lineId = randomUUID();
      const supplierId = randomUUID();
      // These are identities of real inserted rows, never fabricated sourcing references.
      // Baseline RED: origin column is absent. Once added, NOT NULL sourcing
      // constraints must also be relaxed conditionally for this legitimate row.
      await prisma.$transaction(async (tx) => {
        await tx.crmCompany.create({
          data: {
            id: supplierId,
            tenantId,
            legalName: 'Synthetic external supplier',
            displayName: 'Synthetic external supplier',
          },
        });
        await tx.$executeRaw(Prisma.sql`
        INSERT INTO proc_purchase_orders
          (id, "tenantId", "poNo", status, origin, "supplierCompanyId", "supplierCompanyName",
           "responsibleUser", "linkedOrderNo", "totalAmount", "currencyCode",
           "etaDate", "paymentTerms", incoterm, "nextAction", "sourceOfferId",
           "linesJson", "linkedSalesOrderJson", "sourceOfferJson",
           "linkedShipmentsJson", "timelineJson", "updatedAt")
        VALUES (${poId}::uuid, ${tenantId}, ${'U4-' + poId}, 'sent', 'external_document',
          ${supplierId}::uuid, 'Synthetic external supplier', 'U4 checkpoint', '', 'EUR 20.00', 'EUR',
          '', 'Net 30', 'EXW', 'Await explicit supplier confirmation', NULL,
          '[]'::jsonb, 'null'::jsonb, 'null'::jsonb, '[]'::jsonb, '[]'::jsonb, now())
      `);
        await tx.$executeRaw(Prisma.sql`
        INSERT INTO proc_purchase_order_lines
          (id, "tenantId", "purchaseOrderId", "demandAwardId", "demandItemId",
           "sourceOfferLineId", "productId", description, quantity, uom,
           "unitCost", "currencyCode", "lineTotal", "sourceEvidenceJson", "updatedAt")
        VALUES (${lineId}::uuid, ${tenantId}, ${poId}::uuid, NULL, NULL, NULL, NULL,
          'Unmatched external part', 2, 'pcs', 10, 'EUR', 20, '{}'::jsonb, now())
      `);
      });
      const rows = await prisma.$queryRaw<
        Array<Record<string, unknown>>
      >(Prisma.sql`
      SELECT p.origin, p."sourceOfferId", p."sourceDemandGroupId", p."currencyCode",
        p."sourceOfferJson", p."linkedSalesOrderJson", l."demandAwardId",
        l."demandItemId", l."sourceOfferLineId", l."sourceSalesOrderLineId", l."productId"
      FROM proc_purchase_orders p JOIN proc_purchase_order_lines l ON l."purchaseOrderId" = p.id
      WHERE p.id = ${poId}::uuid AND p."tenantId" = ${tenantId} AND l.id = ${lineId}::uuid
    `);
      expect(rows).toEqual([
        {
          origin: 'external_document',
          sourceOfferId: null,
          sourceDemandGroupId: null,
          currencyCode: 'EUR',
          sourceOfferJson: null,
          linkedSalesOrderJson: null,
          demandAwardId: null,
          demandItemId: null,
          sourceOfferLineId: null,
          sourceSalesOrderLineId: null,
          productId: null,
        },
      ]);
      expect(
        await prisma.procSupplierOffer.count({ where: { tenantId } }),
      ).toBe(0);
      expect(await prisma.procDemandGroup.count({ where: { tenantId } })).toBe(
        0,
      );
      expect(await prisma.salesOrder.count({ where: { tenantId } })).toBe(0);
    }));

  it('refuses a legacy linked PO document with no parent before DB/cache/audit effects', async () =>
    scoped(async () => {
      const audit = new AuditService(prisma, tenant, {
        get: () => undefined,
      } as never);
      const documents = new DocumentsService(prisma, audit, tenant);
      const document = await prisma.docLinkedDocument.create({
        data: {
          tenantId,
          entityType: 'purchase_order',
          entityId: randomUUID(),
          documentType: 'invoice',
          documentNo: 'U4-ORPHAN',
          title: 'Original',
          status: 'draft',
          fileCount: 1,
          updatedAtText: '2026-10-01',
        },
      });
      const cacheBefore = structuredClone(await documents.listDocuments());
      const auditBefore = await prisma.authAuditEvent.findMany({
        where: { tenantId },
      });
      // Capture rejection without aborting the subsequent side-effect assertions.
      const result = await documents
        .updateDocumentStatus(
          document.id,
          { status: 'issued', title: 'Changed', fileCount: 9 },
          actor,
        )
        .then(
          (value) => ({ value, error: null }),
          (error) => ({ value: null, error }),
        );
      expect({
        status: result.error?.getStatus?.(),
        database: await prisma.docLinkedDocument.findUnique({
          where: { id: document.id },
        }),
        cache: await documents.listDocuments(),
        audit: await prisma.authAuditEvent.findMany({ where: { tenantId } }),
      }).toEqual({
        status: 404,
        database: document,
        cache: cacheBefore,
        audit: auditBefore,
      });
    }));
});
