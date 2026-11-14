import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  cleanupSupplierUploadFile,
  createAggregateDiskStorage,
} from './supplier-response-upload.storage';

describe('supplier response aggregate disk storage', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'supplier-upload-storage-test-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects the multipart stream as soon as aggregate bytes exceed the cap', async () => {
    const storage = createAggregateDiskStorage(5, root);
    const request = {} as Express.Request;
    const first = await store(storage, request, 'abc');

    await expect(store(storage, request, 'def')).rejects.toMatchObject({
      code: 'LIMIT_FILE_SIZE',
    });
    expect(readdirSync(root, { recursive: true })).toEqual(
      expect.arrayContaining([expect.stringMatching(/\.upload$/)]),
    );

    await cleanupSupplierUploadFile(first);
    expect(readdirSync(root)).toEqual([]);
  });

  it('spools an exact aggregate limit without retaining file buffers', async () => {
    const storage = createAggregateDiskStorage(5, root);
    const request = {} as Express.Request;
    const first = await store(storage, request, 'abc');
    const second = await store(storage, request, 'de');

    expect(first).toMatchObject({ size: 3 });
    expect(second).toMatchObject({ size: 2 });
    expect(first).not.toHaveProperty('buffer');
    expect(second).not.toHaveProperty('buffer');

    await Promise.all([
      cleanupSupplierUploadFile(first),
      cleanupSupplierUploadFile(second),
    ]);
    expect(readdirSync(root)).toEqual([]);
  });
});

async function store(
  storage: ReturnType<typeof createAggregateDiskStorage>,
  request: Express.Request,
  content: string,
): Promise<Partial<Express.Multer.File>> {
  return new Promise((resolve, reject) => {
    storage._handleFile(
      request,
      {
        originalname: 'supplier.txt',
        mimetype: 'text/plain',
        stream: Readable.from(Buffer.from(content)),
      },
      (error, info) => (error ? reject(error) : resolve(info ?? {})),
    );
  });
}
