import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { PriceListsService } from './price-lists.service';

jest.setTimeout(120_000);

const describePostgres =
  process.env.U14_PRICE_LIST_SCALE_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

const CATALOG_SIZE = 20_000;
const MAX_IMPORT_MS = 30_000;
const FIXTURE_BATCH_SIZE = 1_000;

describePostgres('price-list catalog-scale PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const supplierCompanyId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'price-list-scale@example.test',
    displayName: 'Price-list scale buyer',
    roles: ['procurement_manager'],
    permissions: ['price_list.import'],
  };
  const tenantContext = {
    getTenantId: () => tenantId,
    getScopedTenantId: () => tenantId,
    runUnscoped: <T>(callback: () => T) => callback(),
  };
  const productIds = Array.from({ length: CATALOG_SIZE }, () => randomUUID());
  let prisma: PrismaService;
  let service: PriceListsService;
  let connected = false;
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    service = new PriceListsService(
      prisma,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      tenantContext as never,
      {} as never,
    );

    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Price-list scale tenant',
        slug: `price-list-scale-${tenantId}`,
        defaultCurrency: 'USD',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: supplierCompanyId,
        tenantId,
        legalName: 'Price-list scale supplier',
        displayName: 'Price-list scale supplier',
      },
    });

    for (let offset = 0; offset < CATALOG_SIZE; offset += FIXTURE_BATCH_SIZE) {
      const batchIds = productIds.slice(offset, offset + FIXTURE_BATCH_SIZE);
      await prisma.catalogProduct.createMany({
        data: batchIds.map((id, index) => {
          const row = offset + index + 1;
          return {
            id,
            tenantId,
            internalCode: `SCALE-${tenantId}-${row}`,
            defaultName: `Scale catalog item ${row}`,
            baseUomCode: 'pcs',
            lifecycleStatus: 'active',
          };
        }),
      });
      await prisma.catalogSupplierProductLink.createMany({
        data: batchIds.map((productId, index) => {
          const row = offset + index + 1;
          return {
            id: randomUUID(),
            supplierCompanyId,
            productId,
            supplierProductCode: `SUP-${String(row).padStart(5, '0')}`,
          };
        }),
      });
    }
  });

  afterAll(async () => {
    try {
      if (!connected) return;
      await prisma.priceListImport.deleteMany({ where: { tenantId } });
      await prisma.supplierPriceListProfile.deleteMany({ where: { tenantId } });
      await prisma.catalogSupplierProductLink.deleteMany({
        where: { supplierCompanyId },
      });
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({
        where: { id: supplierCompanyId, tenantId },
      });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      if (connected) await prisma.$disconnect();
      connected = false;
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  it(`imports and matches ${CATALOG_SIZE.toLocaleString('en-US')} rows within ${MAX_IMPORT_MS} ms`, async () => {
    const csv = Buffer.from(
      [
        'supplier_code,product_name,unit_price',
        ...Array.from({ length: CATALOG_SIZE }, (_, index) => {
          const row = index + 1;
          return `SUP-${String(row).padStart(5, '0')},Scale catalog item ${row},${row}.25`;
        }),
      ].join('\n'),
    );

    const startedAt = performance.now();
    const result = await service.importPriceList(
      supplierCompanyId,
      'Price-list scale supplier',
      csv,
      'catalog-20000.csv',
      {
        supplierCode: 'A',
        productName: 'B',
        unitPrice: 'C',
        currencyCode: 'USD',
        moq: null,
        leadTimeDays: null,
        effectiveFromCol: null,
        effectiveUntilCol: null,
        headerRow: 1,
        dataStartRow: 2,
      },
      actor,
    );
    const elapsedMs = performance.now() - startedAt;

    expect(result).toMatchObject({
      status: 'active',
      totalRows: CATALOG_SIZE,
      matchedRows: CATALOG_SIZE,
      unmatchedRows: 0,
      errorRows: 0,
    });
    expect(elapsedMs).toBeLessThan(MAX_IMPORT_MS);
    const lastLink = await prisma.catalogSupplierProductLink.findFirstOrThrow({
      where: {
        supplierCompanyId,
        supplierProductCode: `SUP-${String(CATALOG_SIZE).padStart(5, '0')}`,
      },
    });
    expect(lastLink.lastKnownPrice?.toFixed(2)).toBe(`${CATALOG_SIZE}.25`);
    const [coverage] = await prisma.$queryRaw<Array<{ updated_count: bigint }>>`
      SELECT COUNT(*) AS updated_count
      FROM "catalog_supplier_product_links"
      WHERE "supplierCompanyId" = ${supplierCompanyId}::uuid
        AND "lastKnownPrice" IS NOT NULL
    `;
    expect(Number(coverage?.updated_count ?? 0)).toBe(CATALOG_SIZE);
    const importRow = await prisma.priceListImport.findUniqueOrThrow({
      where: { id: result.id },
      select: { unmatchedJson: true },
    });
    expect(importRow.unmatchedJson).toEqual([]);
    const unmatched = await service.getUnmatchedItems(result.id, 0, 50);
    expect(unmatched).toMatchObject({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
  });

  it(`persists and pages ${CATALOG_SIZE.toLocaleString('en-US')} unmatched rows within ${MAX_IMPORT_MS} ms`, async () => {
    const csv = Buffer.from(
      [
        'supplier_code,product_name,unit_price',
        ...Array.from({ length: CATALOG_SIZE }, (_, index) => {
          const row = index + 1;
          return `MISS-${String(row).padStart(5, '0')},Unmatched catalog item ${row},${row}.50`;
        }),
      ].join('\n'),
    );

    const startedAt = performance.now();
    const result = await service.importPriceList(
      supplierCompanyId,
      'Price-list scale supplier',
      csv,
      'catalog-20000-unmatched.csv',
      {
        supplierCode: 'A',
        productName: 'B',
        unitPrice: 'C',
        currencyCode: 'USD',
        moq: null,
        leadTimeDays: null,
        effectiveFromCol: null,
        effectiveUntilCol: null,
        headerRow: 1,
        dataStartRow: 2,
      },
      actor,
    );
    const elapsedMs = performance.now() - startedAt;

    expect(result).toMatchObject({
      status: 'active',
      totalRows: CATALOG_SIZE,
      matchedRows: 0,
      unmatchedRows: CATALOG_SIZE,
      errorRows: 0,
    });
    expect(elapsedMs).toBeLessThan(MAX_IMPORT_MS);
    expect(
      await prisma.priceListUnmatchedItem.count({
        where: { importId: result.id, tenantId },
      }),
    ).toBe(CATALOG_SIZE);
    const [rollbackCopy] = await prisma.$queryRaw<Array<{ row_count: number }>>`
      SELECT jsonb_array_length("unmatchedJson") AS row_count
      FROM "price_list_imports"
      WHERE "id" = ${result.id}::uuid
    `;
    expect(rollbackCopy?.row_count).toBe(CATALOG_SIZE);
    const firstPage = await service.getUnmatchedItems(result.id, 0, 50);
    expect(firstPage).toMatchObject({
      total: CATALOG_SIZE,
      limit: 50,
      offset: 0,
    });
    expect(firstPage.items).toHaveLength(50);
  });

  it('backfills legacy rows while preserving the previous-image JSON copy', async () => {
    const schemaName = `price_list_m84_${randomUUID().replaceAll('-', '')}`;
    const migrationSql = readFileSync(
      resolve(
        process.cwd(),
        'prisma/migrations/20260713020000_price_list_catalog_scale/migration.sql',
      ),
      'utf8',
    );

    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schemaName}"`);
        await tx.$executeRawUnsafe(`
          CREATE TABLE "catalog_supplier_product_links" (
            "supplierCompanyId" uuid NOT NULL,
            "supplierProductCode" text
          )
        `);
        await tx.$executeRawUnsafe(`
          CREATE TABLE "price_list_imports" (
            "id" uuid PRIMARY KEY,
            "tenantId" text NOT NULL,
            "unmatchedJson" jsonb
          )
        `);
        const importId = randomUUID();
        await tx.$executeRawUnsafe(
          `INSERT INTO "price_list_imports" ("id", "tenantId", "unmatchedJson") VALUES ($1::uuid, $2, $3::jsonb)`,
          importId,
          tenantId,
          JSON.stringify([
            {
              rowNumber: 2,
              supplierCode: 'LEGACY-1',
              productName: 'Legacy item',
              unitPrice: 12.5,
              currencyCode: 'USD',
            },
          ]),
        );
        for (const statement of migrationSql.split(/;\s*(?:\r?\n|$)/)) {
          if (statement.trim()) await tx.$executeRawUnsafe(statement);
        }
        const [evidence] = await tx.$queryRawUnsafe<
          Array<{ normalized_count: bigint; rollback_count: number }>
        >(`
          SELECT
            (SELECT COUNT(*) FROM "price_list_unmatched_items") AS normalized_count,
            jsonb_array_length("unmatchedJson") AS rollback_count
          FROM "price_list_imports"
          WHERE "id" = '${importId}'::uuid
        `);
        expect(Number(evidence?.normalized_count ?? 0)).toBe(1);
        expect(evidence?.rollback_count).toBe(1);
      });
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`,
      );
    }
  });
});
