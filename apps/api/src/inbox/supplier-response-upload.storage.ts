import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES } from '../procurement/supplier-response-evidence.types';

const aggregateState = Symbol('supplierResponseAggregateUpload');

interface AggregateUploadState {
  bytes: number;
  failed: boolean;
  directory: string;
}

interface MulterFileStream {
  originalname: string;
  mimetype: string;
  stream: NodeJS.ReadableStream;
}

type StorageCallback = (
  error: Error | null,
  info?: Partial<Express.Multer.File>,
) => void;

type UploadRequest = Express.Request & {
  [aggregateState]?: Promise<AggregateUploadState>;
};

function aggregateLimitError(maxBytes: number): Error & { code: string } {
  return Object.assign(
    new Error(
      `Supplier response files cannot exceed ${maxBytes} bytes in total`,
    ),
    { code: 'LIMIT_FILE_SIZE' },
  );
}

export function createAggregateDiskStorage(
  maxBytes = SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
  temporaryRoot = tmpdir(),
) {
  const stateFor = (request: UploadRequest) => {
    request[aggregateState] ??= mkdtemp(
      join(temporaryRoot, 'toplegen-supplier-response-'),
    ).then((directory) => ({ bytes: 0, failed: false, directory }));
    return request[aggregateState];
  };

  return {
    _handleFile(
      request: UploadRequest,
      file: MulterFileStream,
      callback: StorageCallback,
    ) {
      void stateFor(request)
        .then(async (state) => {
          const filename = `${randomUUID()}.upload`;
          const storagePath = join(state.directory, filename);
          let fileBytes = 0;
          const aggregateLimiter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              if (state.failed) {
                done(aggregateLimitError(maxBytes));
                return;
              }
              fileBytes += chunk.length;
              state.bytes += chunk.length;
              if (state.bytes > maxBytes) {
                state.failed = true;
                done(aggregateLimitError(maxBytes));
                return;
              }
              done(null, chunk);
            },
          });
          try {
            await pipeline(
              file.stream,
              aggregateLimiter,
              createWriteStream(storagePath, { flags: 'wx' }),
            );
            callback(null, {
              destination: state.directory,
              filename,
              path: storagePath,
              size: fileBytes,
            });
          } catch (error) {
            await rm(storagePath, { force: true }).catch(() => undefined);
            await rmdir(state.directory).catch(() => undefined);
            callback(error instanceof Error ? error : new Error(String(error)));
          }
        })
        .catch((error) =>
          callback(error instanceof Error ? error : new Error(String(error))),
        );
    },

    _removeFile(
      _request: UploadRequest,
      file: Partial<Express.Multer.File>,
      callback: (error: Error | null) => void,
    ) {
      void cleanupSupplierUploadFile(file)
        .then(() => callback(null))
        .catch((error) =>
          callback(error instanceof Error ? error : new Error(String(error))),
        );
    },
  };
}

export async function cleanupSupplierUploadFile(
  file: Partial<Express.Multer.File>,
): Promise<void> {
  if (!file.path) return;
  const directory = dirname(file.path);
  await rm(file.path, { force: true });
  await rmdir(directory).catch(() => undefined);
}

export async function cleanupSupplierUploadFiles(
  files: Array<Partial<Express.Multer.File>>,
): Promise<void> {
  await Promise.all(files.map((file) => cleanupSupplierUploadFile(file)));
}

export const supplierResponseUploadStorage = createAggregateDiskStorage();
