import { PassThrough } from 'node:stream';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { of } from 'rxjs';
import { UTF8_FILE_NAMES } from './upload-safety';

const BOUNDARY = 'feat143-boundary';

/** A multipart upload the way a browser sends it: the file name as raw UTF-8. */
function browserUpload(fileName: string) {
  const body = Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="`,
    ),
    Buffer.from(fileName, 'utf8'),
    Buffer.from(
      `"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.3\n%%EOF\n\r\n--${BOUNDARY}--\r\n`,
    ),
  ]);
  const request = Object.assign(new PassThrough(), {
    headers: {
      'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
      'content-length': String(body.length),
    },
  });
  request.end(body);
  return request;
}

/** The name the controller receives after Nest's FileInterceptor has run. */
async function nameAsReceived(
  options: Record<string, unknown>,
  fileName: string,
): Promise<string | undefined> {
  const Interceptor = FileInterceptor('file', options);
  const request: { file?: Express.Multer.File } = browserUpload(fileName);
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
    }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of(null) };

  await new Interceptor().intercept(context, next);
  return request.file?.originalname;
}

describe('UTF8_FILE_NAMES', () => {
  it('keeps a Cyrillic file name as the browser sent it', async () => {
    await expect(
      nameAsReceived({ ...UTF8_FILE_NAMES }, 'Договор 220526-DEL.pdf'),
    ).resolves.toBe('Договор 220526-DEL.pdf');
  });

  it('keeps a Hebrew file name as the browser sent it', async () => {
    await expect(
      nameAsReceived({ ...UTF8_FILE_NAMES }, 'חוזה חתום.pdf'),
    ).resolves.toBe('חוזה חתום.pdf');
  });

  it('is needed: without it the name is read as latin1', async () => {
    // What the attachments upload stored before FEAT-143.
    await expect(nameAsReceived({}, 'Договор 220526-DEL.pdf')).resolves.toBe(
      Buffer.from('Договор 220526-DEL.pdf', 'utf8').toString('latin1'),
    );
  });
});
