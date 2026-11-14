import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createPriceListImportDiskStorage } from './price-list-import.storage';

async function failedUpload(code?: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'price-list-storage-'));
  const storage = createPriceListImportDiskStorage(root);
  const stream = new PassThrough();
  const failure = Object.assign(
    new Error('stream failed'),
    code ? { code } : {},
  );

  try {
    const completed = new Promise<void>((resolve) => {
      storage._handleFile({} as Express.Request, { stream }, (error) => {
        expect(error).toBe(failure);
        resolve();
      });
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    stream.write(Buffer.from('partial bytes'));
    stream.destroy(failure);
    await completed;
    return await readdir(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('price-list import disk storage', () => {
  it('unlinks a partially written artifact when the source stream fails', async () => {
    await expect(failedUpload()).resolves.toEqual([]);
  });

  it('unlinks a partially written artifact when Multer stops at the file limit', async () => {
    await expect(failedUpload('LIMIT_FILE_SIZE')).resolves.toEqual([]);
  });
});
