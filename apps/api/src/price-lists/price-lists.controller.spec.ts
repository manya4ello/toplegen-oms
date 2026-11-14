import { BadRequestException } from '@nestjs/common';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PriceListsController } from './price-lists.controller';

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

describe('Price-list request admission (BUG-167 U7)', () => {
  let root: string;
  let artifactPath: string;
  let previousUploadsDir: string | undefined;
  const enqueue = jest.fn().mockResolvedValue({ status: 'queued' });
  const controller = new PriceListsController({
    enqueuePriceListImport: enqueue,
  } as never);
  const actor = {
    id: 'actor-1',
    tenantId: 'tenant-selected',
    login: 'buyer@example.com',
  } as never;

  beforeEach(async () => {
    enqueue.mockClear();
    root = await mkdtemp(join(tmpdir(), 'price-list-admission-'));
    previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    await mkdir(join(root, 'price-list-imports'));
    artifactPath = join(root, 'price-list-imports', 'owned.upload');
    await writeFile(artifactPath, 'code,name,price\nA-1,Tool,12.50');
  });
  afterEach(async () => {
    if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploadsDir;
    await rm(root, { recursive: true, force: true });
  });
  function file(originalname = 'catalog.csv', mimetype = 'text/csv') {
    return {
      path: artifactPath,
      originalname,
      mimetype,
      size: 29,
    } as Express.Multer.File;
  }
  it.each([
    { ...mapping, dataStartRow: -1e20 },
    { ...mapping, dataStartRow: 0 },
    { ...mapping, dataStartRow: 1.5 },
    { ...mapping, dataStartRow: Number.MAX_SAFE_INTEGER + 1 },
    { ...mapping, headerRow: -1 },
    { ...mapping, supplierCode: {} },
    { ...mapping, unitPrice: 'XFE' },
    { ...mapping, productName: '0' },
    null,
    [],
    'A',
  ])(
    'rejects invalid mapping %j before enqueue and removes its artifact',
    async (invalid) => {
      await expect(
        controller.importPriceList(
          file(),
          {
            supplierCompanyId: 'supplier-1',
            supplierName: 'Supplier',
            mappingJson: JSON.stringify(invalid),
          },
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(enqueue).not.toHaveBeenCalled();
      await expect(access(artifactPath)).rejects.toThrow();
    },
  );
  it.each([
    ['catalog.exe', 'text/csv'],
    ['catalog.csv', 'image/png'],
    ['catalog.xlsx', 'text/csv'],
  ])(
    'rejects incompatible metadata %s / %s before enqueue',
    async (name, mime) => {
      await expect(
        controller.importPriceList(
          file(name, mime),
          {
            supplierCompanyId: 'supplier-1',
            supplierName: 'Supplier',
            mappingJson: JSON.stringify(mapping),
          },
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(enqueue).not.toHaveBeenCalled();
      await expect(access(artifactPath)).rejects.toThrow();
    },
  );
  it('dispatches a legitimate mapping and retains its staged artifact', async () => {
    await expect(
      controller.importPriceList(
        file(),
        {
          supplierCompanyId: 'supplier-1',
          supplierName: 'Supplier',
          mappingJson: JSON.stringify(mapping),
        },
        actor,
      ),
    ).resolves.toEqual({ status: 'queued' });
    expect(enqueue).toHaveBeenCalledWith(
      'supplier-1',
      'Supplier',
      expect.objectContaining({ path: artifactPath }),
      mapping,
      actor,
    );
    await expect(access(artifactPath)).resolves.toBeUndefined();
  });
});
