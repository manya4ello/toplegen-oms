/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { PriceListsService } from './price-lists.service';
import type { ParsedPriceRow } from './price-lists.types';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';

const TENANT_ID = 'tenant-selected';
const SUPPLIER_ID = '11111111-1111-4111-8111-111111111111';

function createHarness() {
  const prisma = {
    connectionEnabled: true,
    priceListImport: {
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    catalogSupplierProductLink: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
    catalogProduct: {
      findFirst: jest.fn().mockResolvedValue({ id: 'product-1' }),
    },
    supplierPriceListProfile: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
    },
    priceListUnmatchedItem: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    priceListImportStagedPrice: {
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    crmCompany: {
      findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER_ID }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1_000),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((callback) => callback(prisma));
  const audit = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-event' }),
    rememberEvent: jest.fn(),
  };
  const tenantContext = {
    getTenantId: jest.fn().mockReturnValue(TENANT_ID),
    run: jest.fn((_tenantId: string, callback: () => unknown) => callback()),
  };
  const products = {
    createProduct: jest.fn(),
    createProductInTransaction: jest.fn().mockResolvedValue({
      product: { id: 'created-product-1' },
    }),
    publishCreatedProduct: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PriceListsService(
    prisma as never,
    audit as never,
    tenantContext as never,
    products as never,
  );

  return { service, prisma, products, audit, tenantContext };
}

function parsedRows(count: number): ParsedPriceRow[] {
  return Array.from({ length: count }, (_, index) => ({
    rowNumber: index + 2,
    supplierCode: `SUP-${String(index + 1).padStart(5, '0')}`,
    productName: `Catalog item ${index + 1}`,
    unitPrice: index + 0.5,
    currencyCode: 'USD',
    validationErrors: [],
  }));
}

const admissionMapping = {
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
};

// Stored entries keep malicious sparse fixtures tiny. The native loader is
// replaced by a sentinel in RED so no oversized worksheet graph is allocated.
function sparseWorkbook(sheetXml: string): Buffer {
  const entries = [
    ['[Content_Types].xml', '<Types/>'],
    ['xl/workbook.xml', '<workbook/>'],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ];
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, contents] of entries) {
    const fileName = Buffer.from(name);
    const data = Buffer.from(contents);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    locals.push(local, fileName, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fileName.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, fileName);
    offset += local.length + fileName.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

describe('supplier spreadsheet validity', () => {
  it('preserves inclusive calendar days, typed dates and ISO instants while rejecting invalid or reversed tiers', async () => {
    const { service } = createHarness();
    const rows = new ExcelJS.Workbook();
    rows.addWorksheet('Prices').addRows([
      ['SKU', 'Product', 'From', 'Price', 'Start', 'End'],
      ['ISO', 'Example', 1, 12, '2028-02-29', '2028-02-29'],
      ['EXCEL', 'Example', 1, 12, new Date('2027-12-31'), new Date('2027-12-31')],
      ['STAMP', 'Example', 1, 12, '2027-12-31T10:00:00+02:00', '2027-12-31T12:00:00Z'],
      ['LOCALE', 'Example', 1, 12, '12/15/2027', '31/12/2027'],
      ['OPEN', 'Example', 1, 12, null, null],
      ['BAD', 'Example', 1, 12, '2027-02-29', '2027-03-01'],
      ['BAD', 'Example', 5, 10, null, null],
      ['TEXT', 'Example', 1, 12, null, 'does not expire'],
      ['REVERSED', 'Example', 1, 12, '2027-03-02', '2027-03-01'],
    ]);
    const result = await service.parseFile(Buffer.from(await rows.xlsx.writeBuffer()), 'validity.xlsx', {
      headerRow: 1, dataStartRow: 2, supplierCode: 'A', productName: 'B', unitPrice: null, currencyCode: 'USD',
      moq: null, leadTimeDays: null, effectiveFromCol: 'E', effectiveUntilCol: 'F',
      priceTiers: { layout: 'rows', mode: 'all_units', columns: [{ quantity: 'C', price: 'D' }] },
    });
    expect(result.validRows.map(row => [row.supplierCode, row.effectiveFrom?.toISOString(), row.effectiveUntil?.toISOString()])).toEqual([
      ['ISO', '2028-02-29T00:00:00.000Z', '2028-02-29T23:59:59.999Z'],
      ['EXCEL', '2027-12-31T00:00:00.000Z', '2027-12-31T23:59:59.999Z'],
      ['STAMP', '2027-12-31T08:00:00.000Z', '2027-12-31T12:00:00.000Z'],
      ['LOCALE', '2027-12-15T00:00:00.000Z', '2027-12-31T23:59:59.999Z'],
      ['OPEN', undefined, undefined],
    ]);
    expect(result.errorRows.map(row => row.rowNumber).sort()).toEqual([10, 7, 8, 9].sort());
  });
});

describe('Price-list persisted and native admission (BUG-167 U7)', () => {
  it('rejects invalid direct service intake before any durable mutation or audit', async () => {
    const { service, prisma, audit } = createHarness();
    await expect(
      service.importPriceList(
        SUPPLIER_ID,
        'Supplier',
        Buffer.from('code,name,price\nA,Tool,1'),
        'catalog.csv',
        { ...admissionMapping, dataStartRow: -1e20 },
        { id: 'actor-1' } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.priceListImport.create).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });
  it('rejects invalid enqueue bytes without job/audit and deletes its actual staged file', async () => {
    const { service, prisma, audit } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-refused-enqueue-'));
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const path = join(root, 'price-list-imports', 'owned.upload');
    await mkdir(join(root, 'price-list-imports'));
    await writeFile(path, '%PDF-1.7\n');
    try {
      await expect(
        service.enqueuePriceListImport(
          SUPPLIER_ID,
          'Supplier',
          { path, originalname: 'catalog.xlsx', size: 9 },
          admissionMapping,
          { id: 'actor-1' } as never,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.priceListImport.create).not.toHaveBeenCalled();
      expect(audit.recordEventDurably).not.toHaveBeenCalled();
      await expect(access(path)).rejects.toThrow();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each(['transient parse', 'checksum mismatch'])(
    'retains the artifact and retry after %s on attempt one',
    async (failure) => {
      const { service, prisma, audit } = createHarness();
      const root = await mkdtemp(join(tmpdir(), 'price-list-transient-'));
      const previousUploadsDir = process.env.UPLOADS_DIR;
      process.env.UPLOADS_DIR = root;
      const artifactPath = join(root, 'price-list-imports', 'owned.upload');
      await mkdir(join(root, 'price-list-imports'));
      await writeFile(artifactPath, 'code,name,price\nA,Tool,1');
      jest
        .spyOn(service, 'parseFile')
        .mockRejectedValue(new Error('transient failure'));
      prisma.priceListImport.findFirst.mockResolvedValueOnce({
        id: 'transient-job',
        tenantId: TENANT_ID,
        supplierCompanyId: SUPPLIER_ID,
        supplierName: 'Supplier',
        fileName: 'catalog.csv',
        status: 'queued',
        processedRows: 0,
        artifactPath,
        artifactSha256: failure === 'checksum mismatch' ? '0'.repeat(64) : null,
        columnMappingJson: admissionMapping,
        actorUserId: 'actor-1',
        actorLogin: 'buyer@example.com',
        completionAuditEventId: 'completion-1',
        attemptCount: 0,
      });
      try {
        await expect(service.processNextImportJob()).resolves.toBe(true);
        expect(prisma.priceListImport.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'queued' }),
          }),
        );
        expect(audit.recordEventDurably).not.toHaveBeenCalled();
        await expect(access(artifactPath)).resolves.toBeUndefined();
      } finally {
        if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
        else process.env.UPLOADS_DIR = previousUploadsDir;
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  it('preserves the artifact when an invalid job loses its failure lease fence', async () => {
    const { service, prisma } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-lost-fence-'));
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const artifactPath = join(root, 'price-list-imports', 'owned.upload');
    await mkdir(join(root, 'price-list-imports'));
    await writeFile(artifactPath, 'code,name,price\nA,Tool,1');
    prisma.priceListImport.findFirst.mockResolvedValueOnce({
      id: 'lost-job',
      tenantId: TENANT_ID,
      supplierCompanyId: SUPPLIER_ID,
      supplierName: 'Supplier',
      fileName: 'catalog.csv',
      status: 'queued',
      processedRows: 0,
      artifactPath,
      artifactSha256: null,
      columnMappingJson: { ...admissionMapping, dataStartRow: 0 },
      actorUserId: 'actor-1',
      actorLogin: 'buyer@example.com',
      completionAuditEventId: 'completion-1',
      attemptCount: 0,
    });
    prisma.priceListImport.updateMany.mockImplementation((args) =>
      Promise.resolve({ count: args.data.status === 'failed' ? 0 : 1 }),
    );
    try {
      await expect(service.processNextImportJob()).rejects.toThrow(
        'failure fence was lost',
      );
      await expect(access(artifactPath)).resolves.toBeUndefined();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each([
    '<worksheet><sheetData><row r="100001"><c r="A100001"><v>1</v></c></row></sheetData></worksheet>',
    '<worksheet><sheetData><row r="1"><c r="XFE1"><v>1</v></c></row></sheetData></worksheet>',
    '<worksheet><dimension ref="A1:XFD100001"/><sheetData/></worksheet>',
  ])(
    'rejects sparse coordinates before the native workbook loader: %s',
    async (xml) => {
      const { service } = createHarness();
      const load = jest
        .spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), 'load')
        .mockRejectedValue(new Error('native loader sentinel'));
      try {
        await expect(
          service.parseFile(
            sparseWorkbook(xml),
            'catalog.xlsx',
            admissionMapping,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(load).not.toHaveBeenCalled();
      } finally {
        load.mockRestore();
      }
    },
  );

  it('fails an invalid persisted mapping on its first attempt and cleans its own artifact', async () => {
    const { service, prisma } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-invalid-job-'));
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const artifactPath = join(root, 'price-list-imports', 'owned.upload');
    await mkdir(join(root, 'price-list-imports'));
    await writeFile(artifactPath, 'code,name,price\nA-1,Tool,12.50');
    const parse = jest
      .spyOn(service, 'parseFile')
      .mockRejectedValue(new Error('parse sentinel'));
    prisma.priceListImport.findFirst.mockResolvedValueOnce({
      id: 'invalid-job',
      tenantId: TENANT_ID,
      supplierCompanyId: SUPPLIER_ID,
      supplierName: 'Supplier',
      fileName: 'catalog.csv',
      status: 'queued',
      processedRows: 0,
      artifactPath,
      artifactSha256: null,
      columnMappingJson: { ...admissionMapping, dataStartRow: -1e20 },
      actorUserId: 'actor-1',
      actorLogin: 'buyer@example.com',
      completionAuditEventId: 'completion-1',
      attemptCount: 0,
      startedAt: null,
    });
    try {
      await expect(service.processNextImportJob()).resolves.toBe(true);
      expect(parse).not.toHaveBeenCalled();
      expect(prisma.priceListImport.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'invalid-job',
            tenantId: TENANT_ID,
            status: 'processing',
            leaseToken: expect.any(String),
          }),
          data: expect.objectContaining({
            status: 'failed',
            completedAt: expect.any(Date),
          }),
        }),
      );
      expect(prisma.catalogSupplierProductLink.update).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      await expect(access(artifactPath)).rejects.toThrow();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['catalog.xlsx', 'catalog.xls'])(
    'characterizes existing native workbook support for %s',
    async (name) => {
      const { service } = createHarness();
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Prices');
      sheet.addRow(['code', 'name', 'price']);
      sheet.addRow(['A-1', 'Tool', 12.5]);
      const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
      await expect(
        service.parseFile(buffer, name, admissionMapping),
      ).resolves.toMatchObject({
        totalRows: 1,
        validRows: [
          expect.objectContaining({ supplierCode: 'A-1', unitPrice: 12.5 }),
        ],
      });
    },
  );
  it('imports a legitimate native 20000-row XLSX with its existing terminal workflow', async () => {
    const { service, prisma } = createHarness();
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Prices');
    sheet.addRow(['code', 'name', 'price']);
    for (let index = 1; index <= 20_000; index += 1)
      sheet.addRow([`SUP-${index}`, `Catalog item ${index}`, index + 0.5]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    // Characterize the actual ExcelJS specimen's per-entry compression ratios
    // as well as running admission and native loading, not a parseFile stub.
    let greatestRatio = 0;
    for (let offset = 0; offset <= buffer.length - 46; offset += 1) {
      if (buffer.readUInt32LE(offset) !== 0x02014b50) continue;
      greatestRatio = Math.max(
        greatestRatio,
        buffer.readUInt32LE(offset + 24) /
          Math.max(buffer.readUInt32LE(offset + 20), 1),
      );
    }
    expect(greatestRatio).toBeLessThanOrEqual(100);
    prisma.catalogSupplierProductLink.findMany.mockImplementation((args) =>
      Promise.resolve(
        (args.where.supplierProductCode.in as string[]).map(
          (supplierProductCode) => ({
            id: `link-${supplierProductCode}`,
            supplierProductCode,
          }),
        ),
      ),
    );
    await expect(
      service.importPriceList(
        SUPPLIER_ID,
        'Native supplier',
        buffer,
        'catalog.xlsx',
        admissionMapping,
        { id: 'actor-1', login: 'buyer@example.com' } as never,
      ),
    ).resolves.toMatchObject({
      status: 'active',
      totalRows: 20_000,
      matchedRows: 20_000,
    });
    expect(prisma.catalogSupplierProductLink.findMany).toHaveBeenCalledTimes(
      20,
    );
  }, 30_000);
});

describe('PriceListsService catalog-scale contracts', () => {
  it('enqueues a durable artifact without parsing it in the request path', async () => {
    const { service, prisma, audit } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-enqueue-'));
    const artifactDirectory = join(root, 'price-list-imports');
    const artifactPath = join(artifactDirectory, 'catalog.upload');
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(artifactPath, 'code,name,price\nA-1,Tool,12.50');
    const parse = jest.spyOn(service, 'parseFile');
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;

    try {
      const result = await service.enqueuePriceListImport(
        SUPPLIER_ID,
        'Durable supplier',
        {
          path: artifactPath,
          originalname: 'catalog.csv',
          size: 34,
        },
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
        {
          id: 'actor-1',
          tenantId: TENANT_ID,
          login: 'buyer@example.com',
          displayName: 'Buyer',
          roles: ['procurement'],
          permissions: ['price_list.import'],
        },
      );

      expect(result).toMatchObject({ status: 'queued', processedRows: 0 });
      expect(parse).not.toHaveBeenCalled();
      expect(prisma.priceListImport.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            artifactPath,
            artifactSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            status: 'queued',
          }),
        }),
      );
      expect(audit.recordEventDurably).toHaveBeenCalledTimes(1);
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes over an expired lease and resumes after the durable progress checkpoint', async () => {
    const { service, prisma, audit } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-resume-'));
    const artifactDirectory = join(root, 'price-list-imports');
    const artifactPath = join(artifactDirectory, 'catalog.upload');
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(artifactPath, 'durable fixture');
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const rows = parsedRows(2_000);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: 2_000,
      validRows: rows,
      errorRows: [],
    });
    prisma.priceListImport.findFirst
      .mockResolvedValueOnce({
        id: '22222222-2222-4222-8222-222222222222',
        tenantId: TENANT_ID,
        supplierCompanyId: SUPPLIER_ID,
        supplierName: 'Resume supplier',
        fileName: 'catalog.csv',
        status: 'processing',
        processedRows: 1_000,
        artifactPath,
        artifactSha256: null,
        columnMappingJson: {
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
        actorUserId: 'actor-1',
        actorLogin: 'buyer@example.com',
        completionAuditEventId: '33333333-3333-4333-8333-333333333333',
        attemptCount: 1,
        startedAt: new Date('2026-07-13T00:00:00.000Z'),
      })
      .mockResolvedValueOnce(null);
    prisma.catalogSupplierProductLink.findMany.mockImplementation((args) => {
      const codes = args.where.supplierProductCode.in as string[];
      return Promise.resolve(
        codes.map((supplierProductCode, index) => ({
          id: `resume-link-${index}`,
          supplierProductCode,
        })),
      );
    });
    prisma.priceListImportStagedPrice.count.mockResolvedValue(2_000);
    prisma.$executeRaw.mockImplementation((query) => {
      const sql = query as { strings?: readonly string[] };
      return Promise.resolve(
        sql.strings
          ?.join(' ')
          .includes('UPDATE "catalog_supplier_product_links"')
          ? 2_000
          : 1_000,
      );
    });

    try {
      await expect(service.processNextImportJob()).resolves.toBe(true);
      await expect(service.processNextImportJob()).resolves.toBe(false);

      expect(prisma.catalogSupplierProductLink.findMany).toHaveBeenCalledTimes(
        1,
      );
      expect(prisma.priceListImport.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ processedRows: 1_000 }),
          data: expect.objectContaining({
            processedRows: { increment: 1_000 },
          }),
        }),
      );
      expect(prisma.priceListImportStagedPrice.deleteMany).toHaveBeenCalledWith(
        {
          where: {
            importId: '22222222-2222-4222-8222-222222222222',
            tenantId: TENANT_ID,
          },
        },
      );
      expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('never changes live prices before atomic promotion and clears terminal staging', async () => {
    const { service, prisma } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-stage-failure-'));
    const artifactDirectory = join(root, 'price-list-imports');
    const artifactPath = join(artifactDirectory, 'catalog.upload');
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(artifactPath, 'durable fixture');
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const rows = parsedRows(1);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: 1,
      validRows: rows,
      errorRows: [],
    });
    prisma.priceListImport.findFirst.mockResolvedValueOnce({
      id: '44444444-4444-4444-8444-444444444444',
      tenantId: TENANT_ID,
      supplierCompanyId: SUPPLIER_ID,
      supplierName: 'Failure supplier',
      fileName: 'catalog.csv',
      status: 'queued',
      processedRows: 0,
      matchedRows: 0,
      unmatchedRows: 0,
      artifactPath,
      artifactSha256: null,
      columnMappingJson: {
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
      actorUserId: 'actor-1',
      actorLogin: 'buyer@example.com',
      completionAuditEventId: '55555555-5555-4555-8555-555555555555',
      attemptCount: 2,
      startedAt: null,
    });
    prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      {
        id: '66666666-6666-4666-8666-666666666666',
        supplierProductCode: rows[0]?.supplierCode,
      },
    ]);
    prisma.$executeRaw.mockResolvedValue(1);
    prisma.priceListImport.updateMany.mockImplementation((args) =>
      Promise.resolve({ count: args.where?.processedRows === 0 ? 0 : 1 }),
    );

    try {
      await expect(service.processNextImportJob()).resolves.toBe(true);

      const livePriceWrites = prisma.$executeRaw.mock.calls.filter((call) => {
        const sql = call[0] as { strings?: readonly string[] };
        return sql.strings
          ?.join(' ')
          .includes('UPDATE "catalog_supplier_product_links"');
      });
      expect(livePriceWrites).toHaveLength(0);
      expect(prisma.priceListImportStagedPrice.deleteMany).toHaveBeenCalledWith(
        {
          where: {
            importId: '44444444-4444-4444-8444-444444444444',
            tenantId: TENANT_ID,
          },
        },
      );
      expect(prisma.priceListUnmatchedItem.deleteMany).toHaveBeenCalledWith({
        where: {
          importId: '44444444-4444-4444-8444-444444444444',
          tenantId: TENANT_ID,
        },
      });
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['queued', 'processing'] as const)(
    'rejects archiving an in-flight %s import without deleting its artifact',
    async (status) => {
      const { service, prisma } = createHarness();
      const root = await mkdtemp(join(tmpdir(), 'price-list-archive-reject-'));
      const artifactDirectory = join(root, 'price-list-imports');
      const artifactPath = join(artifactDirectory, 'catalog.upload');
      await mkdir(artifactDirectory, { recursive: true });
      await writeFile(artifactPath, 'keep me');
      const previousUploadsDir = process.env.UPLOADS_DIR;
      process.env.UPLOADS_DIR = root;
      prisma.priceListImport.findFirst.mockResolvedValue({
        id: '77777777-7777-4777-8777-777777777777',
        tenantId: TENANT_ID,
        status,
        artifactPath,
      });

      try {
        await expect(
          service.updateImportStatus(
            '77777777-7777-4777-8777-777777777777',
            'archived',
            { id: 'actor-1', login: 'buyer@example.com' } as never,
          ),
        ).rejects.toThrow('cannot be archived while it is in flight');
        await expect(access(artifactPath)).resolves.toBeUndefined();
      } finally {
        if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
        else process.env.UPLOADS_DIR = previousUploadsDir;
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('archives a terminal import with a conditional transition, then cleans its artifact', async () => {
    const { service, prisma } = createHarness();
    const root = await mkdtemp(join(tmpdir(), 'price-list-archive-terminal-'));
    const artifactDirectory = join(root, 'price-list-imports');
    const artifactPath = join(artifactDirectory, 'catalog.upload');
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(artifactPath, 'remove me');
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: '88888888-8888-4888-8888-888888888888',
      tenantId: TENANT_ID,
      status: 'active',
      artifactPath,
    });

    try {
      await service.updateImportStatus(
        '88888888-8888-4888-8888-888888888888',
        'archived',
        { id: 'actor-1', login: 'buyer@example.com' } as never,
      );

      expect(prisma.priceListImport.updateMany).toHaveBeenCalledWith({
        where: {
          id: '88888888-8888-4888-8888-888888888888',
          tenantId: TENANT_ID,
          status: 'active',
        },
        data: { status: 'archived' },
      });
      await expect(access(artifactPath)).rejects.toThrow();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('parses quoted CSV fields, escaped quotes, embedded newlines, and semicolon files', async () => {
    const { service } = createHarness();
    const mapping = {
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
    };

    const comma = await service.parseFile(
      Buffer.from(
        'code,name,price\r\nA-1,"Tool, ""precision""",12.50\r\nA-2,"Two\nlines",13.25',
      ),
      'quoted.csv',
      mapping,
    );
    const semicolon = await service.parseFile(
      Buffer.from('code;name;price\nB-1;Semicolon tool;14,50'),
      'semicolon.csv',
      mapping,
    );

    expect(comma.validRows).toMatchObject([
      {
        supplierCode: 'A-1',
        productName: 'Tool, "precision"',
        unitPrice: 12.5,
      },
      { supplierCode: 'A-2', productName: 'Two\nlines', unitPrice: 13.25 },
    ]);
    expect(semicolon.validRows[0]).toMatchObject({
      supplierCode: 'B-1',
      productName: 'Semicolon tool',
      unitPrice: 14.5,
    });
  });

  it('matches 20,000 rows with bounded lookup and write batches', async () => {
    const { service, prisma } = createHarness();
    const rows = parsedRows(20_000);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: rows.length,
      validRows: rows,
      errorRows: [],
    });
    prisma.catalogSupplierProductLink.findMany.mockImplementation((args) => {
      const codes = args.where.supplierProductCode.in as string[];
      return Promise.resolve(
        codes.map((supplierProductCode, index) => ({
          id: `link-${index}-${supplierProductCode}`,
          supplierProductCode,
        })),
      );
    });

    const result = await service.importPriceList(
      SUPPLIER_ID,
      'Scale supplier',
      Buffer.from('fixture handled by parseFile spy'),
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
      {
        id: 'actor-1',
        tenantId: TENANT_ID,
        login: 'buyer@example.com',
        displayName: 'Buyer',
        roles: ['procurement'],
        permissions: ['price_list.import'],
      },
    );

    expect(result).toMatchObject({
      totalRows: 20_000,
      matchedRows: 20_000,
      unmatchedRows: 0,
      status: 'active',
    });
    expect(prisma.catalogSupplierProductLink.findFirst).not.toHaveBeenCalled();
    expect(prisma.catalogSupplierProductLink.update).not.toHaveBeenCalled();
    expect(
      prisma.catalogSupplierProductLink.findMany.mock.calls.length,
    ).toBeLessThanOrEqual(20);
    expect(prisma.$executeRaw.mock.calls.length).toBeLessThanOrEqual(21);
  });

  it('returns only the requested unmatched page while preserving the total', async () => {
    const { service, prisma } = createHarness();
    const unmatchedJson = parsedRows(20_000).map((row) => ({
      supplierCode: row.supplierCode,
      productName: row.productName,
      unitPrice: row.unitPrice,
      currencyCode: row.currencyCode,
    }));
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedJson,
    });

    const page = await service.getUnmatchedItems('import-1', 19_950, 50);

    expect(page).toMatchObject({
      total: 20_000,
      limit: 50,
      offset: 19_950,
      supplierCompanyId: SUPPLIER_ID,
    });
    expect(page.items).toHaveLength(50);
    expect(page.items[0]?.supplierCode).toBe('SUP-19951');
  });

  it('persists 20,000 unmatched rows in bounded batches instead of one JSON blob', async () => {
    const { service, prisma } = createHarness();
    const rows = parsedRows(20_000);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: rows.length,
      validRows: rows,
      errorRows: [],
    });

    const result = await service.importPriceList(
      SUPPLIER_ID,
      'Scale supplier',
      Buffer.from('fixture handled by parseFile spy'),
      'unmatched-20000.csv',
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
      {
        id: 'actor-1',
        tenantId: TENANT_ID,
        login: 'buyer@example.com',
        displayName: 'Buyer',
        roles: ['procurement'],
        permissions: ['price_list.import'],
      },
    );

    expect(result).toMatchObject({ matchedRows: 0, unmatchedRows: 20_000 });
    expect(prisma.priceListUnmatchedItem.createMany).toHaveBeenCalledTimes(20);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('reads a normalized unmatched page with database skip/take', async () => {
    const { service, prisma } = createHarness();
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedRows: 20_000,
      unmatchedJson: null,
    });
    prisma.priceListUnmatchedItem.count.mockResolvedValue(20_000);
    prisma.priceListUnmatchedItem.findMany.mockResolvedValue(
      parsedRows(50).map((row, index) => ({
        id: `item-${index}`,
        rowNumber: 19_951 + index,
        supplierCode: row.supplierCode,
        productName: row.productName,
        unitPrice: row.unitPrice,
        currencyCode: row.currencyCode,
        effectiveFrom: null,
        effectiveUntil: null,
      })),
    );

    const page = await service.getUnmatchedItems('import-1', 19_950, 50);

    expect(page.items).toHaveLength(50);
    expect(page.total).toBe(20_000);
    expect(prisma.priceListUnmatchedItem.count).not.toHaveBeenCalled();
    expect(prisma.priceListUnmatchedItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 19_950, take: 50 }),
    );
  });

  it('filters unmatched rows in PostgreSQL and returns the filtered total', async () => {
    const { service, prisma } = createHarness();
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedRows: 20_000,
      unmatchedJson: null,
    });
    prisma.priceListUnmatchedItem.count.mockResolvedValue(17);
    prisma.priceListUnmatchedItem.findMany.mockResolvedValue([]);

    const page = await service.getUnmatchedItems(
      'import-1',
      0,
      50,
      'precision',
    );

    expect(page.total).toBe(17);
    expect(prisma.priceListUnmatchedItem.count).toHaveBeenCalledWith({
      where: {
        importId: 'import-1',
        tenantId: TENANT_ID,
        OR: [
          { supplierCode: { contains: 'precision', mode: 'insensitive' } },
          { productName: { contains: 'precision', mode: 'insensitive' } },
        ],
      },
    });
    expect(prisma.priceListUnmatchedItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: expect.any(Array) }),
        orderBy: [{ rowNumber: 'asc' }, { id: 'asc' }],
      }),
    );
  });

  it('uses import-owned supplier and item data in one transaction when matching manually', async () => {
    const { service, prisma } = createHarness();
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedJson: null,
    });
    prisma.priceListUnmatchedItem.findFirst.mockResolvedValue({
      id: 'item-1',
      importId: 'import-1',
      tenantId: TENANT_ID,
      rowNumber: 2,
      supplierCode: 'AUTHORITATIVE-CODE',
      productName: 'Item',
      unitPrice: 12.5,
      currencyCode: 'USD',
      effectiveFrom: null,
      effectiveUntil: null,
    });
    prisma.priceListUnmatchedItem.deleteMany.mockResolvedValue({ count: 1 });
    prisma.priceListImport.updateMany.mockResolvedValue({ count: 1 });

    await service.matchUnmatchedItem(
      {
        importId: 'import-1',
        unmatchedItemId: 'item-1',
        supplierCode: 'IGNORED-CLIENT-CODE',
        productId: 'product-1',
        supplierCompanyId: SUPPLIER_ID,
      },
      {
        id: 'actor-1',
        tenantId: TENANT_ID,
        login: 'buyer@example.com',
        displayName: 'Buyer',
        roles: ['procurement'],
        permissions: ['price_list.import'],
      },
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.catalogSupplierProductLink.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          supplierCompanyId: SUPPLIER_ID,
          supplierProductCode: 'AUTHORITATIVE-CODE',
        }),
      }),
    );
  });

  it('leaves a visible failed import when a catalog batch cannot be persisted', async () => {
    const { service, prisma } = createHarness();
    const rows = parsedRows(1);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: 1,
      validRows: rows,
      errorRows: [],
    });
    prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { id: 'link-1', supplierProductCode: rows[0].supplierCode },
    ]);
    prisma.$executeRaw.mockRejectedValueOnce(
      new Error('database write failed'),
    );

    await expect(
      service.importPriceList(
        SUPPLIER_ID,
        'Scale supplier',
        Buffer.from('fixture'),
        'failed.csv',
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
        {
          id: 'actor-1',
          tenantId: TENANT_ID,
          login: 'buyer@example.com',
          displayName: 'Buyer',
          roles: ['procurement'],
          permissions: ['price_list.import'],
        },
      ),
    ).rejects.toThrow('database write failed');
    expect(prisma.priceListImport.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
  });

  it('rejects a supplier outside the current tenant before creating an import', async () => {
    const { service, prisma } = createHarness();
    prisma.crmCompany.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.importPriceList(
        SUPPLIER_ID,
        'Cross-tenant supplier',
        Buffer.from('code,name,price'),
        'tenant.csv',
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
        {
          id: 'actor-1',
          tenantId: TENANT_ID,
          login: 'buyer@example.com',
          displayName: 'Buyer',
          roles: ['procurement'],
          permissions: ['price_list.import'],
        },
      ),
    ).rejects.toThrow('Supplier company not found');
    expect(prisma.priceListImport.create).not.toHaveBeenCalled();
  });

  it('rolls back when a bulk update affects fewer links than requested', async () => {
    const { service, prisma } = createHarness();
    const rows = parsedRows(2);
    jest.spyOn(service, 'parseFile').mockResolvedValue({
      totalRows: rows.length,
      validRows: rows,
      errorRows: [],
    });
    prisma.catalogSupplierProductLink.findMany.mockResolvedValue(
      rows.map((row, index) => ({
        id: `link-${index}`,
        supplierProductCode: row.supplierCode,
      })),
    );
    prisma.$executeRaw.mockResolvedValueOnce(1);

    await expect(
      service.importPriceList(
        SUPPLIER_ID,
        'Scale supplier',
        Buffer.from('fixture'),
        'partial.csv',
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
        {
          id: 'actor-1',
          tenantId: TENANT_ID,
          login: 'buyer@example.com',
          displayName: 'Buyer',
          roles: ['procurement'],
          permissions: ['price_list.import'],
        },
      ),
    ).rejects.toThrow('updated 1 of 2 links');
  });

  it('creates a product and claims the unmatched row in one transaction', async () => {
    const { service, prisma, products } = createHarness();
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedJson: null,
    });
    prisma.priceListUnmatchedItem.findFirst.mockResolvedValue({
      id: 'item-1',
      importId: 'import-1',
      tenantId: TENANT_ID,
      rowNumber: 2,
      supplierCode: 'NEW-CODE',
      productName: 'New product',
      unitPrice: 12.5,
      currencyCode: 'USD',
      effectiveFrom: null,
      effectiveUntil: null,
    });
    prisma.priceListUnmatchedItem.deleteMany.mockResolvedValue({ count: 1 });

    const result = await service.createAndMatchUnmatchedItem(
      {
        importId: 'import-1',
        unmatchedItemId: 'item-1',
        supplierCode: 'NEW-CODE',
        supplierCompanyId: SUPPLIER_ID,
        productName: 'New product',
        sku: 'new-001',
      },
      {
        id: 'actor-1',
        tenantId: TENANT_ID,
        login: 'buyer@example.com',
        displayName: 'Buyer',
        roles: ['procurement'],
        permissions: ['price_list.import'],
      },
    );

    expect(result).toEqual({ productId: 'created-product-1', matched: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(products.createProductInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        internalCode: 'new-001',
        defaultName: 'New product',
      }),
      prisma,
    );
    expect(products.publishCreatedProduct).toHaveBeenCalledTimes(1);
  });

  it('does not publish a product when the unmatched claim loses a race', async () => {
    const { service, prisma, products } = createHarness();
    prisma.priceListImport.findFirst.mockResolvedValue({
      id: 'import-1',
      supplierCompanyId: SUPPLIER_ID,
      unmatchedJson: null,
    });
    prisma.priceListUnmatchedItem.findFirst.mockResolvedValue(null);

    await expect(
      service.createAndMatchUnmatchedItem(
        {
          importId: 'import-1',
          unmatchedItemId: 'missing-item',
          supplierCode: 'NEW-CODE',
          supplierCompanyId: SUPPLIER_ID,
          productName: 'New product',
          sku: 'new-002',
        },
        {
          id: 'actor-1',
          tenantId: TENANT_ID,
          login: 'buyer@example.com',
          displayName: 'Buyer',
          roles: ['procurement'],
          permissions: ['price_list.import'],
        },
      ),
    ).rejects.toThrow('Unmatched item not found');
    expect(products.publishCreatedProduct).not.toHaveBeenCalled();
  });
});
