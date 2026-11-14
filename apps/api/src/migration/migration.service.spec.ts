import * as ExcelJS from 'exceljs';
import { BadRequestException } from '@nestjs/common';
import { deflateRawSync } from 'node:zlib';
import type { AuthUser } from '../auth/auth.types';
import { MigrationService } from './migration.service';

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { id: 'actor-1' } as AuthUser;

async function workbookBuffer(values: unknown[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Import').addRow(values);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function makeService() {
  const tx = {
    finBalanceEntry: { create: jest.fn() },
    finBalanceEvent: { create: jest.fn() },
  };
  const prisma = {
    connectionEnabled: true,
    crmCompany: {
      findFirst: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    crmCompanyRole: { upsert: jest.fn() },
    catalogProduct: {
      findFirst: jest.fn(),
      create: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn(),
    },
    finBalanceEntry: {
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const tenantContext = { getTenantId: () => TENANT_ID };
  return {
    service: new MigrationService(prisma as never, tenantContext as never),
    prisma,
    tx,
  };
}

describe('MigrationService tenant isolation', () => {
  it('scopes company lookup and creation to the active tenant', async () => {
    const { service, prisma } = makeService();
    prisma.crmCompany.findFirst.mockResolvedValue(null);
    prisma.crmCompany.create.mockResolvedValue({ id: 'company-1' });

    await service.importCompanies(
      await workbookBuffer(['Acme Ltd', 'customer', 'IL-123']),
      { legalName: 'A', role: 'B', taxId: 'C' },
      actor,
    );

    expect(prisma.crmCompany.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, taxId: 'IL-123' },
      select: { id: true },
    });
    expect(prisma.crmCompany.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: TENANT_ID }),
      }),
    );
  });

  it('never upserts a product through the global internalCode key', async () => {
    const { service, prisma } = makeService();
    prisma.catalogProduct.findFirst.mockResolvedValue(null);
    prisma.catalogProduct.create.mockResolvedValue({ id: 'product-1' });

    await service.importProducts(
      await workbookBuffer(['SKU-1', 'Bearing', 'pcs']),
      { internalCode: 'A', defaultName: 'B', baseUomCode: 'C' },
      actor,
    );

    expect(prisma.catalogProduct.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, internalCode: 'SKU-1' },
      select: { id: true },
    });
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
    expect(prisma.catalogProduct.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: TENANT_ID }),
      }),
    );
  });

  it('scopes balance company resolution to the active tenant', async () => {
    const { service, prisma } = makeService();
    prisma.crmCompany.findFirst.mockResolvedValue({
      id: 'company-1',
      legalName: 'Acme Ltd',
    });
    prisma.finBalanceEntry.findFirst.mockResolvedValue(null);

    await service.importBalances(
      await workbookBuffer([
        'Acme Ltd',
        'receivable',
        'OPEN-1',
        'ILS',
        '125.50',
        '2026-07-15',
      ]),
      {
        companyName: 'A',
        kind: 'B',
        referenceNo: 'C',
        currencyCode: 'D',
        amount: 'E',
        dueDate: 'F',
      },
      actor,
    );

    expect(prisma.crmCompany.findFirst).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        legalName: { contains: 'Acme Ltd', mode: 'insensitive' },
      },
      select: { id: true, legalName: true },
    });
  });

  it('returns tenant-scoped migration status counts', async () => {
    const { service, prisma } = makeService();
    prisma.crmCompany.count.mockResolvedValue(1);
    prisma.catalogProduct.count.mockResolvedValue(2);
    prisma.finBalanceEntry.count.mockResolvedValue(3);
    prisma.finBalanceEntry.findFirst.mockResolvedValue(null);

    await service.getStatus();

    expect(prisma.crmCompany.count).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
    });
    expect(prisma.catalogProduct.count).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
    });
    expect(prisma.finBalanceEntry.count).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
    });
    expect(prisma.finBalanceEntry.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
  });
});

// Adversarial containers are inspected only by admission. The loader sentinel
// below prevents ExcelJS from allocating their sparse/oversized native graph.
function admissionWorkbook(
  worksheet: string,
  options: { compress?: boolean; declaredSize?: number; additionalEntries?: number; workbook?: string } = {},
): Buffer {
  const entries: Array<[string, string]> = [
    ['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', options.workbook ?? '<workbook/>'],
    ['xl/worksheets/sheet1.xml', worksheet],
  ];
  for (let index = 0; index < (options.additionalEntries ?? 0); index += 1) entries.push([`custom/${index}.bin`, '']);
  const localParts: Buffer[] = []; const centralParts: Buffer[] = []; let offset = 0;
  entries.forEach(([name, text], index) => {
    const nameBytes = Buffer.from(name); const bytes = Buffer.from(text);
    const method = index === 2 && options.compress ? 8 : 0;
    const compressed = method === 8 ? deflateRawSync(bytes) : bytes;
    const size = index === 2 && options.declaredSize !== undefined ? options.declaredSize : bytes.length;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42); centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  });
  const central = Buffer.concat(centralParts); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}
function worksheetCells(count: number): string {
  let xml = '<worksheet><sheetData>'; let remaining = count; let row = 1;
  while (remaining > 0) {
    const cells: string[] = []; const columns = Math.min(remaining, 16_384);
    for (let column = 1; column <= columns; column += 1) {
      let letters = ''; let index = column;
      while (index > 0) { index -= 1; letters = String.fromCharCode(65 + index % 26) + letters; index = Math.floor(index / 26); }
      cells.push(`<c r="${letters}${row}"><v>1</v></c>`);
    }
    xml += `<row r="${row}">${cells.join('')}</row>`; remaining -= columns; row += 1;
  }
  return `${xml}</sheetData></worksheet>`;
}
const admissionRoutes = [
  { method: 'importCompanies', required: ['legalName', 'role'], primary: 'legalName', optional: 'notes', mapping: { legalName: 'A', role: 'B' } },
  { method: 'importProducts', required: ['defaultName', 'baseUomCode'], primary: 'defaultName', optional: 'description', mapping: { defaultName: 'A', baseUomCode: 'B' } },
  { method: 'importBalances', required: ['companyName', 'kind', 'amount', 'dueDate'], primary: 'companyName', optional: 'notes', mapping: { companyName: 'A', kind: 'B', referenceNo: 'C', currencyCode: 'D', amount: 'E', dueDate: 'F' } },
] as const;
function noAdmissionEffects(fixture: ReturnType<typeof makeService>) {
  expect(fixture.prisma.crmCompany.findFirst).not.toHaveBeenCalled(); expect(fixture.prisma.crmCompany.create).not.toHaveBeenCalled();
  expect(fixture.prisma.crmCompanyRole.upsert).not.toHaveBeenCalled(); expect(fixture.prisma.catalogProduct.findFirst).not.toHaveBeenCalled();
  expect(fixture.prisma.catalogProduct.create).not.toHaveBeenCalled(); expect(fixture.prisma.catalogProduct.upsert).not.toHaveBeenCalled();
  expect(fixture.prisma.finBalanceEntry.findFirst).not.toHaveBeenCalled(); expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
  expect(fixture.tx.finBalanceEntry.create).not.toHaveBeenCalled(); expect(fixture.tx.finBalanceEvent.create).not.toHaveBeenCalled();
}
function nativeLoaderSentinel() {
  return jest.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), 'load').mockImplementation(async () => {
    throw new BadRequestException('Native loader construction sentinel');
  });
}

describe('Migration direct-service mapping/file admission before native/effects (BUG-167 U6)', () => {
  for (const route of admissionRoutes) {
    const shapes: Array<[string, unknown]> = [
      ['null', null], ['array', []], ['scalar', 'A'], ['empty object', {}],
      ['unknown key', { ...route.mapping, injected: 'C' }],
      ['object required column', { ...route.mapping, [route.primary]: {} }],
      ['number required column', { ...route.mapping, [route.primary]: 1 }],
      ['boolean optional column', { ...route.mapping, [route.optional]: true }],
      ['zero column', { ...route.mapping, [route.primary]: '0' }],
      ['fraction column', { ...route.mapping, [route.primary]: '1.5' }],
      ['unsafe numeric column', { ...route.mapping, [route.primary]: '9007199254740992' }],
      ['negative column', { ...route.mapping, [route.primary]: '-1' }],
      ['XFE column', { ...route.mapping, [route.primary]: 'XFE' }],
      ['malformed column', { ...route.mapping, [route.primary]: 'A0' }],
      ...route.required.map((key): [string, unknown] => [`missing required ${key}`, { ...route.mapping, [key]: undefined }]),
      ...route.required.map((key): [string, unknown] => [`null required ${key}`, { ...route.mapping, [key]: null }]),
    ];
    it.each(shapes)(`${route.method}: rejects %s with400 before native lookup/mutation`, async (_name, mapping) => {
      const fixture = makeService(); const load = nativeLoaderSentinel();
      try {
        await expect(fixture.service[route.method](admissionWorkbook('<worksheet><sheetData/></worksheet>'), mapping as never, actor)).rejects.toBeInstanceOf(BadRequestException);
        expect(load).not.toHaveBeenCalled(); noAdmissionEffects(fixture);
      } finally { load.mockRestore(); }
    });
    it.each([
      ['missing', undefined], ['empty', Buffer.alloc(0)],
      ['renamed PDF', Buffer.from('%PDF-1.7\nsmall fixture')], ['renamed text', Buffer.from('company,role\nAcme,customer')],
      ['truncated ZIP', Buffer.from('PK\x03\x04')], ['over10MiB', Buffer.alloc(10 * 1024 * 1024 + 1)],
    ])(`${route.method}: rejects %s bytes with400 before native/effects`, async (_name, buffer) => {
      const fixture = makeService(); const load = nativeLoaderSentinel();
      try {
        await expect(fixture.service[route.method](buffer as Buffer, route.mapping, actor)).rejects.toBeInstanceOf(BadRequestException);
        expect(load).not.toHaveBeenCalled(); noAdmissionEffects(fixture);
      } finally { load.mockRestore(); }
    });
  }
  it.each([
    ['sparse row', () => admissionWorkbook('<worksheet><sheetData><row r="100001"/></sheetData></worksheet>')],
    ['sparse column', () => admissionWorkbook('<worksheet><sheetData><row r="1"><c r="XFE1"><v>1</v></c></row></sheetData></worksheet>')],
    ['oversized dimension', () => admissionWorkbook('<worksheet><dimension ref="A1:A100001"/><sheetData/></worksheet>')],
    ['over200000 cells', () => admissionWorkbook(worksheetCells(200_001))],
    ['over2000 ZIP entries', () => admissionWorkbook('<worksheet><sheetData/></worksheet>', { additionalEntries: 1_998 })],
    ['forged low expanded size', () => admissionWorkbook(`<worksheet>${'x'.repeat(100_000)}</worksheet>`, { compress: true, declaredSize: 100 })],
    ['over100 expansion ratio', () => admissionWorkbook(`<worksheet>${'x'.repeat(100_000)}</worksheet>`, { compress: true })],
    ['oversized merged rectangle', () => admissionWorkbook('<worksheet><sheetData/><mergeCells><mergeCell ref="A1:XFD14"/></mergeCells></worksheet>')],
    ['oversized named rectangle', () => admissionWorkbook('<worksheet><sheetData/></worksheet>', { workbook: '<workbook><definedNames><definedName name="TooLarge">\'Import\'!$A$1:$XFD$13</definedName></definedNames></workbook>' })],
  ] as const)('rejects %s before native graph or partial import', async (_name, makeBuffer) => {
    const fixture = makeService(); const load = nativeLoaderSentinel();
    try {
      await expect(fixture.service.importCompanies(makeBuffer(), { legalName: 'A', role: 'B' }, actor)).rejects.toBeInstanceOf(BadRequestException);
      expect(load).not.toHaveBeenCalled(); noAdmissionEffects(fixture);
    } finally { load.mockRestore(); }
  });
  it('admits the200000-cell boundary before a native dispatch sentinel without allocating its graph', async () => {
    const fixture = makeService(); const load = nativeLoaderSentinel(); const buffer = admissionWorkbook(worksheetCells(200_000));
    try {
      await expect(fixture.service.importCompanies(buffer, { legalName: 'A', role: 'B' }, actor)).rejects.toThrow('Native loader construction sentinel');
      expect(load).toHaveBeenCalledTimes(1); noAdmissionEffects(fixture);
    } finally { load.mockRestore(); }
  });
});

describe('Migration native XLSX legitimate mapping/count compatibility', () => {
  it.each(['', '   '])('keeps optional blank selectors (%j) and leading-zero digit columns', async (blank) => {
    const { service, prisma } = makeService(); prisma.crmCompany.findFirst.mockResolvedValue(null); prisma.crmCompany.create.mockResolvedValue({ id: 'company-1' });
    const result = await service.importCompanies(await workbookBuffer(['Acme Ltd', 'customer']), { legalName: '000001', role: 'B', displayName: blank, notes: blank }, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(prisma.crmCompany.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ legalName: 'Acme Ltd', displayName: 'Acme Ltd', notes: undefined }) }));
  });
  it('keeps company digit/trimmed-letter mapping and optional nulls', async () => {
    const { service, prisma } = makeService(); prisma.crmCompany.findFirst.mockResolvedValue(null); prisma.crmCompany.create.mockResolvedValue({ id: 'company-1' });
    const result = await service.importCompanies(await workbookBuffer(['Компания שלום', 'supplier']), { legalName: ' 1 ', role: ' b ', displayName: null, taxId: null, notes: null }, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(prisma.crmCompany.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, legalName: 'Компания שלום', displayName: 'Компания שלום' }) }));
  });
  it('keeps product digit/lowercase mapping and optional nulls', async () => {
    const { service, prisma } = makeService(); prisma.catalogProduct.findFirst.mockResolvedValue(null); prisma.catalogProduct.create.mockResolvedValue({ id: 'product-1' });
    const result = await service.importProducts(await workbookBuffer(['Подшипник שלום', 'pcs']), { defaultName: 'a', baseUomCode: '2', internalCode: null, brandName: null }, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(prisma.catalogProduct.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, defaultName: 'Подшипник שלום', baseUomCode: 'pcs' }) }));
  });
  it('keeps balance null optional fields and the empty currency-cell ILS fallback', async () => {
    const { service, prisma, tx } = makeService(); prisma.crmCompany.findFirst.mockResolvedValue({ id: 'company-1', legalName: 'Acme Ltd' }); prisma.finBalanceEntry.findFirst.mockResolvedValue(null);
    const result = await service.importBalances(await workbookBuffer(['Acme Ltd', 'payable', 'OPEN-2', '', '125.50', '2026-10-05']),
      { companyName: '1', kind: 'b', referenceNo: '3', currencyCode: 'D', amount: '5', dueDate: 'F', notes: null }, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(tx.finBalanceEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, currencyCode: 'ILS', companyId: 'company-1' }) }));
    expect(tx.finBalanceEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, currencyCode: 'ILS' }) }));
  });
  it.each([undefined, null])('keeps the ILS fallback for an omitted/null currency mapping (%s)', async (currencyCode) => {
    const { service, prisma, tx } = makeService(); prisma.crmCompany.findFirst.mockResolvedValue({ id: 'company-1', legalName: 'Acme Ltd' }); prisma.finBalanceEntry.findFirst.mockResolvedValue(null);
    const mapping = { companyName: 'A', kind: 'B', referenceNo: 'C', amount: 'D', dueDate: 'E', notes: null,
      ...(currencyCode === null ? { currencyCode } : {}) };
    const result = await service.importBalances(await workbookBuffer(['Acme Ltd', 'payable', 'OPEN-3', '125.50', '2026-10-05']), mapping, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(tx.finBalanceEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, currencyCode: 'ILS', companyId: 'company-1' }) }));
    expect(tx.finBalanceEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT_ID, currencyCode: 'ILS' }) }));
  });
  it.each([undefined, null])('keeps the existing empty-reference identity for an omitted/null reference mapping (%s)', async (referenceNo) => {
    const { service, prisma, tx } = makeService(); prisma.crmCompany.findFirst.mockResolvedValue({ id: 'company-1', legalName: 'Acme Ltd' }); prisma.finBalanceEntry.findFirst.mockResolvedValue(null);
    const mapping = { companyName: 'A', kind: 'B', amount: 'C', dueDate: 'D', notes: null,
      ...(referenceNo === null ? { referenceNo } : {}) };
    const result = await service.importBalances(await workbookBuffer(['Acme Ltd', 'payable', '125.50', '2026-10-05']), mapping, actor);
    expect(result).toMatchObject({ total: 1, imported: 1, skipped: 0, errors: [] });
    expect(prisma.finBalanceEntry.findFirst).toHaveBeenCalledWith({ where: { tenantId: TENANT_ID, referenceNo: '', kind: 'payable' }, select: { id: true } });
    expect(tx.finBalanceEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ referenceNo: '', currencyCode: 'ILS' }) }));
    expect(tx.finBalanceEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sourceNo: '' }) }));
  });
});
