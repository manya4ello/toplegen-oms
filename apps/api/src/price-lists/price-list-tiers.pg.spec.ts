import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workbook } from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { PriceListsService } from './price-lists.service';
import type { ColumnMapping } from './price-lists.types';

const url = process.env.TEST_POSTGRES_URL;
(url ? describe : describe.skip)('supplier price tiers in spreadsheets', () => {
  const tenantId = randomUUID(), supplier = randomUUID(), product = randomUUID(), other = randomUUID();
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'buyer@example.test', displayName: 'Buyer', roles: [], permissions: ['price_list.import'] };
  const mapping: ColumnMapping = { supplierCode: 'A', productName: 'B', unitPrice: null, currencyCode: 'USD',
    moq: null, leadTimeDays: null, effectiveFromCol: null, effectiveUntilCol: null, dataStartRow: 2, headerRow: 1 };
  const previous = { DATABASE_URL: process.env.DATABASE_URL, DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT, UPLOADS_DIR: process.env.UPLOADS_DIR };
  let db: PrismaService, service: PriceListsService, root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'supplier-price-tiers-'));
    process.env.UPLOADS_DIR = root;
    await mkdir(join(root, 'price-list-imports'));
    process.env.DATABASE_URL = url;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    const context = { getTenantId: () => tenantId, getScopedTenantId: () => tenantId,
      run: <T>(_id: string, callback: () => T) => callback(), runUnscoped: <T>(callback: () => T) => callback() };
    db = new PrismaService(context as never);
    await db.connectIfConfigured();
    service = new PriceListsService(db, { recordEvent: jest.fn(), recordEventDurably: jest.fn().mockResolvedValue({ id: randomUUID() }), rememberEvent: jest.fn() } as never, context as never, {} as never);
    await db.tenant.create({ data: { id: tenantId, name: 'Supplier spreadsheet', slug: tenantId, trialEndsAt: new Date('2030-01-01') } });
    await db.crmCompany.create({ data: { tenantId, id: supplier, legalName: 'Example Supplier', displayName: 'Example Supplier' } });
    for (const id of [product, other]) await db.catalogProduct.create({ data: { id, tenantId, internalCode: id, defaultName: 'Sample product', baseUomCode: 'pcs', lifecycleStatus: 'active' } });
    await db.catalogSupplierProductLink.create({ data: { supplierCompanyId: supplier, productId: product, supplierProductCode: 'A' } });
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (root) await rm(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });
  const readLink = (id: string) => db.catalogSupplierProductLink.findUniqueOrThrow({ where: { supplierCompanyId_productId: { supplierCompanyId: supplier, productId: id } } });

  it('presents the exact schedule after synchronous columns, queued multi-row import and unmatched review; scalar replacement clears it', async () => {
    const wb = new Workbook();
    wb.addWorksheet('Prices').addRows([['Code', 'Name', 'From', 'Price', 'From', 'Price'], ['A', 'Widget', 1, 12.5, 20, 11]]);
    const columns: ColumnMapping = { ...mapping, priceTiers: { layout: 'columns', mode: 'all_units', columns: [{ quantity: 'C', price: 'D' }, { quantity: 'E', price: 'F' }] } };
    await service.importPriceList(supplier, 'Example Supplier', Buffer.from(await wb.xlsx.writeBuffer()), 'columns.xlsx', columns, actor);
    const tiers = [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '20', unitPrice: '11' }];
    expect((await readLink(product)).priceSchedule).toEqual({ mode: 'all_units', tiers });
    const rows: ColumnMapping = { ...mapping, priceTiers: { layout: 'rows', mode: 'graduated', columns: [{ quantity: 'C', price: 'D' }] } };
    const queued = new Workbook();
    queued.addWorksheet('Prices').addRows([['Code', 'Name', 'From', 'Price'], ['A', 'Widget', 20, 11], ['B', 'Spare', 1, 12.5],
      ['A', '', 1, 12.5], ['B', '', 20, 11], ['BAD', 'Invalid', 1, 2], ['BAD', 'Invalid', 1, 3]]);
    const bytes = Buffer.from(await queued.xlsx.writeBuffer()), path = join(root, 'price-list-imports', 'queued.upload');
    await writeFile(path, bytes);
    const job = await service.enqueuePriceListImport(supplier, 'Example Supplier', { path, size: bytes.length, originalname: 'rows.xlsx' }, rows, actor);
    expect(await service.processNextImportJob()).toBe(true);
    expect(await service.getImportStatus(job.id)).toMatchObject({ matchedRows: 1, unmatchedRows: 1, errorRows: 1 });
    const schedule = { mode: 'graduated', tiers };
    expect((await readLink(product)).priceSchedule).toEqual(schedule);
    const pending = await service.getUnmatchedItems(job.id, 0, 50);
    expect(pending.items).toMatchObject([{ supplierCode: 'B', priceSchedule: schedule }]);
    await service.matchUnmatchedItem({ importId: job.id, unmatchedItemId: pending.items[0]!.id, supplierCode: 'B', productId: other, supplierCompanyId: supplier }, actor);
    expect((await readLink(other)).priceSchedule).toEqual(schedule);
    expect((await service.getLinePrices(supplier, [product], true))[0]?.priceSchedule).toEqual(schedule);
    expect((await service.getLinePrices(supplier, [product]))[0]?.priceSchedule).toBeUndefined();
    await service.importPriceList(supplier, 'Example Supplier', Buffer.from('Code,Name,Price\nA,Widget,9.50'), 'single.csv', { ...mapping, unitPrice: 'C' }, actor);
    expect((await readLink(product)).priceSchedule).toBeNull();
    expect((await service.getLinePrices(supplier, [product], true))[0]?.priceSchedule).toBeNull();
  });
  it('preserves the stored expiry and grid when a later upload supplies invalid validity', async () => {
    const columns: ColumnMapping = { ...mapping, effectiveFromCol: 'E', effectiveUntilCol: 'F',
      priceTiers: { layout: 'columns', mode: 'all_units', columns: [{ quantity: 'C', price: 'D' }] } };
    const upload = (start: string, end: string, price: string) => service.importPriceList(supplier, 'Example Supplier',
      Buffer.from(['SKU,Product,Quantity,Price,Start,End', ['A', 'Widget', '1', price, start, end].join(',')].join('\n')), 'validity.csv', columns, actor);
    const good = await upload('2027-12-01', '31/12/2027', '8.50');
    expect(good.matchedRows).toBe(1);
    for (const [start, end] of [['2027-12-01', 'unknown'], ['2027-12-31', '2027-12-01']] as const) {
      expect(await upload(start, end, '2')).toMatchObject({ matchedRows: 0, errorRows: 1 });
    }
    const saved = await readLink(product);
    expect(saved.effectiveUntil?.toISOString()).toBe('2027-12-31T23:59:59.999Z');
    expect(saved.priceSchedule).toEqual({ mode: 'all_units', tiers: [{ fromQuantity: '1', unitPrice: '8.5' }] });
  });

});
