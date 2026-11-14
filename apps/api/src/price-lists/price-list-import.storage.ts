import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  PRICE_LIST_IMPORT_LIMITS,
  PriceListImportAdmissionError,
} from './price-list-import.admission';

interface MulterFileStream {
  stream: NodeJS.ReadableStream;
}

type StorageCallback = (
  error: Error | null,
  info?: Partial<Express.Multer.File>,
) => void;

export function resolvePriceListImportRoot(): string {
  const storageRoot =
    process.env.UPLOADS_DIR?.trim() ||
    process.env.STORAGE_LOCAL_ROOT?.trim() ||
    join(process.cwd(), 'uploads');
  return resolve(storageRoot, 'price-list-imports');
}

export function assertPriceListImportArtifactPath(
  artifactPath: string,
  storageRoot = resolvePriceListImportRoot(),
): void {
  if (typeof artifactPath !== 'string' || !artifactPath)
    throw new PriceListImportAdmissionError(
      'Price-list artifact path is required',
    );
  const pathFromRoot = relative(resolve(storageRoot), resolve(artifactPath));
  if (
    !pathFromRoot ||
    pathFromRoot === '..' ||
    pathFromRoot.startsWith(`..\\`) ||
    pathFromRoot.startsWith('../') ||
    isAbsolute(pathFromRoot)
  ) {
    throw new PriceListImportAdmissionError(
      'Price-list artifact path is outside storage',
    );
  }
}

async function assertOwnedArtifact(
  artifactPath: string,
  storageRoot = resolvePriceListImportRoot(),
): Promise<number> {
  assertPriceListImportArtifactPath(artifactPath, storageRoot);
  const info = await lstat(artifactPath);
  if (!info.isFile() || info.isSymbolicLink())
    throw new PriceListImportAdmissionError(
      'Price-list artifact must be an owned regular file',
    );
  const [root, file] = await Promise.all([
    realpath(storageRoot),
    realpath(artifactPath),
  ]);
  assertPriceListImportArtifactPath(file, root);
  return info.size;
}

export async function readPriceListImportArtifact(
  artifactPath: string,
): Promise<Buffer> {
  const storedSize = await assertOwnedArtifact(artifactPath);
  if (storedSize > PRICE_LIST_IMPORT_LIMITS.uploadBytes)
    throw new PriceListImportAdmissionError(
      'Price-list artifact exceeds 10 MiB',
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of createReadStream(artifactPath)) {
    const bytes = Buffer.from(chunk as Buffer);
    size += bytes.length;
    if (size > PRICE_LIST_IMPORT_LIMITS.uploadBytes)
      throw new PriceListImportAdmissionError(
        'Price-list artifact exceeds 10 MiB',
      );
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

async function removeOwnedArtifact(
  artifactPath: string,
  storageRoot = resolvePriceListImportRoot(),
): Promise<void> {
  assertPriceListImportArtifactPath(artifactPath, storageRoot);
  try {
    await assertOwnedArtifact(artifactPath, storageRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await rm(artifactPath, { force: true });
}

export function createPriceListImportDiskStorage(
  storageRoot = resolvePriceListImportRoot(),
) {
  const root = resolve(storageRoot);
  return {
    _handleFile(
      _request: Express.Request,
      file: MulterFileStream,
      callback: StorageCallback,
    ) {
      // The upload stream may fail while the destination directory is still
      // being created. Keep that early error handled until pipeline attaches
      // its own listener; pipeline still observes the destroyed stream.
      const handleEarlyStreamError = () => undefined;
      file.stream.on('error', handleEarlyStreamError);
      void (async () => {
        await mkdir(root, { recursive: true });
        const filename = `${randomUUID()}.upload`;
        const storagePath = join(root, filename);
        let size = 0;
        const countBytes = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            size += chunk.length;
            done(null, chunk);
          },
        });
        try {
          await pipeline(
            file.stream,
            countBytes,
            createWriteStream(storagePath, { flags: 'wx' }),
          );
          callback(null, {
            destination: root,
            filename,
            path: storagePath,
            size,
          });
        } catch (error) {
          await rm(storagePath, { force: true }).catch(() => undefined);
          callback(error instanceof Error ? error : new Error(String(error)));
        } finally {
          file.stream.removeListener('error', handleEarlyStreamError);
        }
      })().catch((error) => {
        file.stream.removeListener('error', handleEarlyStreamError);
        callback(error instanceof Error ? error : new Error(String(error)));
      });
    },

    _removeFile(
      _request: Express.Request,
      file: Partial<Express.Multer.File>,
      callback: (error: Error | null) => void,
    ) {
      void (
        file.path ? removeOwnedArtifact(file.path, root) : Promise.resolve()
      )
        .then(() => callback(null))
        .catch((error) =>
          callback(error instanceof Error ? error : new Error(String(error))),
        );
    },
  };
}

export async function cleanupPriceListImportArtifact(
  file: Partial<Express.Multer.File>,
): Promise<void> {
  if (file.path) await removeOwnedArtifact(file.path);
}

export const priceListImportDiskStorage = createPriceListImportDiskStorage();
