import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  normalizeSourceDescriptors,
  verifyMultipartSources,
} from './external-intake.validation';

const bytes = Buffer.from('original source bytes');
const descriptor = () => ({
  fileId: 'source-1',
  fileName: 'source.txt',
  mimeType: 'text/plain',
  fileSize: bytes.length,
  contentHash: createHash('sha256').update(bytes).digest('hex'),
});
const multipart = () => ({
  fileId: 'source-1',
  file: {
    buffer: bytes,
    size: bytes.length,
    originalname: 'source.txt',
    mimetype: 'text/plain',
  } as Express.Multer.File,
});

describe('external intake exact source contract', () => {
  it('retains the exact reviewed metadata and bytes', () => {
    const sources = normalizeSourceDescriptors([descriptor()]);
    expect(sources).toEqual([descriptor()]);
    expect(
      verifyMultipartSources(
        sources.map((s) => ({
          ...s,
          origin: { kind: 'manual_upload' as const },
        })),
        [multipart()],
      )[0].file.buffer,
    ).toBe(bytes);
  });

  it.each(['', '   ', ' TEXT/PLAIN ', 'APPLICATION/OCTET-STREAM'])(
    'preserves admitted literal MIME %j and requires the exact declaration on reselection',
    (mimeType) => {
      const original = { ...descriptor(), mimeType };
      const sources = normalizeSourceDescriptors([original]).map((source) => ({
        ...source,
        origin: { kind: 'manual_upload' as const },
      }));
      const upload = multipart();
      upload.file.mimetype = mimeType;
      expect(sources[0].mimeType).toBe(mimeType);
      expect(verifyMultipartSources(sources, [upload])[0].file).toBe(
        upload.file,
      );
      upload.file.mimetype =
        mimeType.trim().toLowerCase() || 'application/octet-stream';
      expect(() => verifyMultipartSources(sources, [upload])).toThrow(
        ConflictException,
      );
    },
  );

  it.each(
    [
      [],
      Array.from({ length: 11 }, (_, i) => ({
        ...descriptor(),
        fileId: `source-${i}`,
      })),
      [descriptor(), descriptor()],
      [{ ...descriptor(), fileId: '../escape' }],
      [{ ...descriptor(), contentHash: 'not-a-hash' }],
      [{ ...descriptor(), fileSize: 0 }],
      [{ ...descriptor(), fileSize: 25 * 1024 * 1024 + 1 }],
      [{ ...descriptor(), upstreamAttachmentId: 'not-an-id' }],
      [{ ...descriptor(), fileName: '../source.txt' }],
      [{ ...descriptor(), mimeType: 'text/plain\nspoof' }],
      [{ ...descriptor(), mimeType: '\ntext/plain ' }],
      [{ ...descriptor(), mimeType: 'text/plain\u0000' }],
      [{ ...descriptor(), mimeType: 'text/plain\u007f' }],
      [{ ...descriptor(), mimeType: 'text plain' }],
      [{ ...descriptor(), mimeType: 'text/' }],
      Array.from({ length: 3 }, (_, i) => ({
        ...descriptor(),
        fileId: `source-${i}`,
        fileSize: 20 * 1024 * 1024,
      })),
    ].map((input) => ({ input })),
  )('rejects malformed or unbounded descriptors: %j', ({ input }) => {
    expect(() => normalizeSourceDescriptors(input)).toThrow(
      BadRequestException,
    );
  });

  it.each(['bytes', 'size', 'name', 'mime', 'duplicate', 'missing'])(
    'refuses changed multipart %s before a write',
    (change) => {
      const source = {
        ...descriptor(),
        origin: { kind: 'manual_upload' as const },
      };
      const upload = multipart();
      if (change === 'bytes')
        upload.file.buffer = Buffer.from('changed source bytes!!');
      if (change === 'size') upload.file.size += 1;
      if (change === 'name') upload.file.originalname = 'different.txt';
      if (change === 'mime') upload.file.mimetype = 'application/pdf';
      expect(() =>
        verifyMultipartSources(
          [source],
          change === 'missing'
            ? []
            : change === 'duplicate'
              ? [upload, upload]
              : [upload],
        ),
      ).toThrow(ConflictException);
    },
  );
});
