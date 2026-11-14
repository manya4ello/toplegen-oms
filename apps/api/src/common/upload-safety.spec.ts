import { BadRequestException } from '@nestjs/common';
import {
  ATTACHMENTS_ANY_POLICY,
  IMAGES_POLICY,
  OFFICE_DOCUMENTS_POLICY,
  SUPPLIER_EVIDENCE_POLICY,
  assertSupplierEvidenceNameAndMime,
  assertFileSizeWithin,
  assertFileTypeAllowed,
  UTF8_FILE_NAMES,
} from './upload-safety';

function fakeFile(over: Partial<Express.Multer.File>): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: 'file.bin',
    encoding: '7bit',
    mimetype: 'application/octet-stream',
    size: 0,
    stream: null as never,
    destination: '',
    filename: '',
    path: '',
    buffer: Buffer.alloc(0),
    ...over,
  } as Express.Multer.File;
}

describe('assertFileTypeAllowed', () => {
  it('accepts a file whose extension and declared MIME match', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({ mimetype: 'application/pdf', originalname: 'doc.pdf' }),
        OFFICE_DOCUMENTS_POLICY,
      ),
    ).not.toThrow();
  });

  it('accepts a file whose extension is whitelisted even if mimetype is octet-stream', () => {
    // curl --form 'file=...;type=application/octet-stream' without explicit type.
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({
          mimetype: 'application/octet-stream',
          originalname: 'report.xlsx',
        }),
        OFFICE_DOCUMENTS_POLICY,
      ),
    ).not.toThrow();
  });

  it('rejects a file with neither mimetype nor extension matching', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({
          mimetype: 'application/x-msdownload',
          originalname: 'evil.exe',
        }),
        OFFICE_DOCUMENTS_POLICY,
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects extension-less files when mimetype is not whitelisted', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({
          mimetype: 'application/octet-stream',
          originalname: 'no-ext',
        }),
        OFFICE_DOCUMENTS_POLICY,
      ),
    ).toThrow(BadRequestException);
  });

  it('treats mimetype check case-insensitively', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({ mimetype: 'IMAGE/PNG', originalname: 'logo.png' }),
        IMAGES_POLICY,
      ),
    ).not.toThrow();
  });

  it('attachments policy accepts both office docs and images', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({ mimetype: 'image/jpeg', originalname: 'photo.jpg' }),
        ATTACHMENTS_ANY_POLICY,
      ),
    ).not.toThrow();
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({ mimetype: 'application/pdf', originalname: 'spec.pdf' }),
        ATTACHMENTS_ANY_POLICY,
      ),
    ).not.toThrow();
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({
          mimetype:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          originalname: 'customer-order.xlsx',
        }),
        ATTACHMENTS_ANY_POLICY,
      ),
    ).not.toThrow();
  });

  it('rejects mimetype-spoofed exe (real extension wins)', () => {
    expect(() =>
      assertFileTypeAllowed(
        fakeFile({ mimetype: 'image/png', originalname: 'evil.exe' }),
        IMAGES_POLICY,
      ),
    ).toThrow(BadRequestException);
  });
});

// Fixed contract examples, independent of the runtime policy MIME/extension lists.
const officeCompatibilityCases: Array<[string, string[]]> = [
  ['document.pdf', ['application/pdf']],
  ['document.doc', ['application/msword']],
  ['document.docx', [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/x-zip-compressed',
  ]],
  ['spreadsheet.xls', ['application/vnd.ms-excel']],
  ['spreadsheet.xlsx', [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/x-zip-compressed',
  ]],
  ['presentation.ppt', ['application/vnd.ms-powerpoint']],
  ['presentation.pptx', [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/x-zip-compressed',
  ]],
  ['notes.txt', ['text/plain']],
  ['table.csv', ['text/csv', 'text/plain', 'application/vnd.ms-excel']],
  ['readme.md', ['text/markdown', 'text/plain']],
];
const imageCompatibilityCases: Array<[string, string[]]> = [
  ['photo.png', ['image/png']],
  ['photo.jpg', ['image/jpeg']],
  ['photo.jpeg', ['image/jpeg']],
  ['photo.webp', ['image/webp']],
  ['photo.gif', ['image/gif']],
  ['drawing.svg', ['image/svg+xml']],
];

describe.each([
  ['Office', OFFICE_DOCUMENTS_POLICY, officeCompatibilityCases],
  ['images', IMAGES_POLICY, imageCompatibilityCases],
] as const)('%s metadata compatibility', (_name, policy, cases) => {
  it.each(cases)('accepts supported MIME aliases and generic fallback for %s', (originalname, specificMimes) => {
    for (const mimetype of [...specificMimes, '', 'application/octet-stream']) {
      const file = fakeFile({ originalname, mimetype });
      expect(() => assertFileTypeAllowed(file, policy)).not.toThrow();
      expect(() => assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY)).not.toThrow();
    }
  });
});

describe.each([
  ['Office', OFFICE_DOCUMENTS_POLICY, 'application/pdf', 'document.pdf'],
  ['images', IMAGES_POLICY, 'image/png', 'photo.png'],
  ['attachments', ATTACHMENTS_ANY_POLICY, 'image/png', 'document.pdf'],
] as const)('%s metadata rejection', (_name, policy, allowedMime, supportedName) => {
  it.each(['evil.exe', 'invoice.html', 'archive.zip', 'no-extension', '', 'invoice.', 'drawing.svg.exe'])(
    'rejects unsupported final extension in %s even with an allowed MIME',
    (originalname) => {
      expect(() => assertFileTypeAllowed(fakeFile({ originalname, mimetype: allowedMime }), policy))
        .toThrow(BadRequestException);
    },
  );

  it.each(['text/html', 'application/x-msdownload', 'application/x-dosexec'])(
    'rejects a supported extension with explicit %s MIME',
    (mimetype) => {
      expect(() => assertFileTypeAllowed(fakeFile({ originalname: supportedName, mimetype }), policy))
        .toThrow(BadRequestException);
    },
  );
});

describe('common upload metadata boundary', () => {
  it.each([
    ['invoice.pdf', 'image/png', OFFICE_DOCUMENTS_POLICY],
    ['invoice.pdf', 'image/png', ATTACHMENTS_ANY_POLICY],
    ['photo.png', 'application/pdf', IMAGES_POLICY],
    ['photo.png', 'application/pdf', ATTACHMENTS_ANY_POLICY],
    ['document.docx', 'application/pdf', OFFICE_DOCUMENTS_POLICY],
    ['spreadsheet.xlsx', 'application/msword', ATTACHMENTS_ANY_POLICY],
    ['photo.jpg', 'image/png', IMAGES_POLICY],
    ['document.pdf', 'application/zip', ATTACHMENTS_ANY_POLICY],
    ['spreadsheet.xls', 'application/zip', OFFICE_DOCUMENTS_POLICY],
  ] as const)('rejects mismatched %s / %s', (originalname, mimetype, policy) => {
    expect(() => assertFileTypeAllowed(fakeFile({ originalname, mimetype }), policy))
      .toThrow(BadRequestException);
  });

  it.each(imageCompatibilityCases)('Office excludes image %s with any allowed fallback', (originalname, mimes) => {
    for (const mimetype of [...mimes, '', 'application/octet-stream']) {
      expect(() => assertFileTypeAllowed(fakeFile({ originalname, mimetype }), OFFICE_DOCUMENTS_POLICY))
        .toThrow(BadRequestException);
    }
  });

  it.each([
    ['Договор.PDF', ' APPLICATION/PDF '],
    ['Договор.PDF', ' APPLICATION/OCTET-STREAM '],
    ['הזמנה.XLSX', ' APPLICATION/VND.OPENXMLFORMATS-OFFICEDOCUMENT.SPREADSHEETML.SHEET '],
    ['Фото.PNG', ' IMAGE/PNG '],
    ['הזמנה.PDF', '   '],
  ])('compares case/whitespace without rewriting %s or raw MIME', (originalname, mimetype) => {
    const file = fakeFile({ originalname, mimetype, size: 7, buffer: Buffer.from('content') });
    const snapshot = { ...file };
    Object.freeze(file);
    expect(() => assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY)).not.toThrow();
    expect(file).toEqual(snapshot);
    expect(file.buffer).toBe(snapshot.buffer);
    expect(UTF8_FILE_NAMES).toEqual({ defParamCharset: 'utf8' });
  });

  it('keeps the existing public 400 error shape and message', () => {
    let error: unknown;
    try {
      assertFileTypeAllowed(fakeFile({ originalname: 'evil.exe', mimetype: 'image/png' }), IMAGES_POLICY);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).getResponse()).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'File type not allowed (image/png). Accepted: .png, .jpg, .webp, .gif, .svg',
    });
  });
});

describe('assertFileSizeWithin', () => {
  it('accepts files at or below the limit', () => {
    expect(() =>
      assertFileSizeWithin(
        fakeFile({ size: 1024 * 1024, originalname: 'a.pdf' }),
        1024 * 1024,
      ),
    ).not.toThrow();
  });

  it('rejects files above the limit', () => {
    expect(() =>
      assertFileSizeWithin(
        fakeFile({ size: 1024 * 1024 + 1, originalname: 'a.pdf' }),
        1024 * 1024,
      ),
    ).toThrow(BadRequestException);
  });

  it('error message references the size limit in MB', () => {
    let thrown: BadRequestException | null = null;
    try {
      assertFileSizeWithin(
        fakeFile({ size: 5 * 1024 * 1024, originalname: 'big.pdf' }),
        1024 * 1024,
      );
    } catch (err) {
      thrown = err as BadRequestException;
    }
    expect(thrown?.message).toContain('1 MB');
  });
});

describe('supplier evidence policy', () => {
  it.each([
    ['quote.pdf', 'application/pdf'],
    [
      'quote.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['quote.csv', 'text/csv'],
    ['quote.txt', 'text/plain'],
    ['quote.png', 'image/png'],
    ['quote.jpg', 'image/jpeg'],
    ['quote.jpeg', 'image/jpeg'],
    ['quote.webp', 'image/webp'],
  ])('accepts matching %s / %s', (originalname, mimetype) => {
    expect(() =>
      assertSupplierEvidenceNameAndMime(fakeFile({ originalname, mimetype })),
    ).not.toThrow();
  });

  it.each([
    ['quote.svg', 'image/svg+xml'],
    ['quote.html', 'text/html'],
    ['quote.zip', 'application/zip'],
    [
      'quote.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    ['quote.xls', 'application/vnd.ms-excel'],
    ['quote.gif', 'image/gif'],
    ['quote.tiff', 'image/tiff'],
  ])('rejects unsupported %s / %s', (originalname, mimetype) => {
    expect(() =>
      assertSupplierEvidenceNameAndMime(fakeFile({ originalname, mimetype })),
    ).toThrow(BadRequestException);
  });

  it('requires extension and declared MIME to describe the same allowed type', () => {
    expect(() =>
      assertSupplierEvidenceNameAndMime(
        fakeFile({ originalname: 'quote.pdf', mimetype: 'image/png' }),
      ),
    ).toThrow(BadRequestException);
  });

  it.each([
    ['quote.pdf', 'application/octet-stream'],
    ['quote.pdf', ''],
    ['quote.xlsx', 'application/zip'],
    ['quote.xlsx', 'application/x-zip-compressed'],
    ['quote.csv', 'text/plain'],
    ['quote.csv', 'application/vnd.ms-excel'],
  ])('keeps supplier evidence narrower for %s / %s', (originalname, mimetype) => {
    expect(() => assertSupplierEvidenceNameAndMime(fakeFile({ originalname, mimetype })))
      .toThrow(BadRequestException);
  });

  it('preserves supplier case/whitespace comparison and raw UTF-8 metadata', () => {
    const file = fakeFile({ originalname: 'Предложение.PDF', mimetype: ' APPLICATION/PDF ' });
    const snapshot = { ...file };
    Object.freeze(file);
    expect(() => assertSupplierEvidenceNameAndMime(file)).not.toThrow();
    expect(file).toEqual(snapshot);
  });

  it('keeps the strict supplier policy separate from the generic upload policy', () => {
    expect(SUPPLIER_EVIDENCE_POLICY.extensions).not.toContain('.docx');
    expect(ATTACHMENTS_ANY_POLICY.extensions).toContain('.docx');
  });
});
