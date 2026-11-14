/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { spawn } from 'node:child_process';
import { deflateRawSync, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import {
  LinuxCgroupPdfSandboxProvider,
  SupplierDocumentExtractionService,
  type SupplierPdfCgroupIo,
  type SupplierPdfChildSpawner,
  type SupplierPdfParser,
  type SupplierPdfSandboxLease,
  type SupplierPdfSandboxProvider,
} from './supplier-document-extraction.service';
import {
  SUPPLIER_EVIDENCE_MAX_TEXT_CHARS,
  type SupplierEvidenceValidation,
} from './supplier-response-evidence.types';

function png(width = 20, height = 10): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function pdf(pageCount: number, withText = false): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  for (let index = 0; index < pageCount; index += 1)
    pageIds.push(3 + index * 2);
  const fontId = 3 + pageCount * 2;
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  for (let index = 0; index < pageCount; index += 1) {
    const pageId = pageIds[index]!;
    const contentId = pageId + 1;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    const stream = withText
      ? `BT /F1 12 Tf 72 720 Td (Supplier SKU-123 quantity 10 unit PCS price USD 5 lead 7 days) Tj ET`
      : '';
    objects[contentId] =
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  }
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let id = 1; id <= fontId; id += 1) {
    offsets[id] = Buffer.byteLength(body);
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body);
  body += `xref\n0 ${fontId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= fontId; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'binary');
}

function compressedTextPdf(textCharacters: number): Buffer {
  const operators: string[] = [];
  let remaining = textCharacters;
  while (remaining > 0) {
    const itemCharacters = Math.min(10_000, remaining);
    operators.push(`(${'A'.repeat(itemCharacters)}) Tj 0 -1 Td`);
    remaining -= itemCharacters;
  }
  const content = deflateSync(
    Buffer.from(
      `BT /F1 0.001 Tf 72 720 Td ${operators.join(' ')} ET`,
      'binary',
    ),
    { level: 9 },
  );
  const objects: Buffer[] = [
    Buffer.alloc(0),
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'binary'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'binary'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      'binary',
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`,
        'binary',
      ),
      content,
      Buffer.from('\nendstream', 'binary'),
    ]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'binary')];
  const offsets: number[] = [0];
  let byteLength = chunks[0]!.length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = byteLength;
    const object = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, 'binary'),
      objects[id]!,
      Buffer.from('\nendobj\n', 'binary'),
    ]);
    chunks.push(object);
    byteLength += object.length;
  }
  const xrefOffset = byteLength;
  const xref = [
    `xref\n0 ${objects.length}\n`,
    '0000000000 65535 f \n',
    ...offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  ].join('');
  chunks.push(Buffer.from(xref, 'binary'));
  return Buffer.concat(chunks);
}

function unicodeTextPdf(): Buffer {
  // A real PDF ToUnicode CMap maps three single-byte glyphs to Cyrillic.
  const text =
    'Supplier ' + String.fromCharCode(0x80, 0x81, 0x82) + '-12 quantity 3 PCS';
  const stream = `BT /F1 12 Tf 72 720 Td <${Buffer.from(text, 'binary').toString('hex')}> Tj ET`;
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /FixtureUnicode def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
4 beginbfrange <00> <7F> <0000> <80> <80> <0410> <81> <81> <0411> <82> <82> <0412> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;
  const objects = [
    '',
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>',
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body, 'binary');
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1))
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'binary');
}

function appendForgedZipBomb(xlsx: Buffer): Buffer {
  const signature = Buffer.from('504b0506', 'hex');
  const eocd = xlsx.lastIndexOf(signature);
  if (eocd < 0) throw new Error('fixture EOCD missing');
  const originalEntries = xlsx.readUInt16LE(eocd + 10);
  const originalCentralSize = xlsx.readUInt32LE(eocd + 12);
  const originalCentralOffset = xlsx.readUInt32LE(eocd + 16);
  const originalCentral = xlsx.subarray(
    originalCentralOffset,
    originalCentralOffset + originalCentralSize,
  );
  const prefix = xlsx.subarray(0, originalCentralOffset);
  const name = Buffer.from('xl/forged-bomb.bin');
  const actual = Buffer.alloc(100 * 1024 * 1024 + 1, 0x41);
  const compressed = deflateRawSync(actual, { level: 9 });
  const forgedUncompressedSize = 1024 * 1024;
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(forgedUncompressedSize, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(forgedUncompressedSize, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(prefix.length, 42);
  name.copy(central, 46);
  const nextCentralOffset = prefix.length + local.length + compressed.length;
  const nextCentralSize = originalCentral.length + central.length;
  const nextEocd = Buffer.alloc(22);
  nextEocd.writeUInt32LE(0x06054b50, 0);
  nextEocd.writeUInt16LE(originalEntries + 1, 8);
  nextEocd.writeUInt16LE(originalEntries + 1, 10);
  nextEocd.writeUInt32LE(nextCentralSize, 12);
  nextEocd.writeUInt32LE(nextCentralOffset, 16);
  return Buffer.concat([
    prefix,
    local,
    compressed,
    originalCentral,
    central,
    nextEocd,
  ]);
}

function testPdfSandbox(
  overrides: Partial<SupplierPdfSandboxLease> = {},
): SupplierPdfSandboxProvider {
  return {
    async create() {
      return {
        async attach() {},
        async didExceedMemory() {
          return false;
        },
        async cleanup() {},
        ...overrides,
      };
    },
  };
}

function missingSwapControlIo(
  swaps: string | Error,
  options: { missingPidsControl?: boolean } = {},
): SupplierPdfCgroupIo {
  return {
    async readText(path) {
      if (path.endsWith('cgroup.controllers')) return 'memory pids';
      if (path.endsWith('memory.events')) return 'oom 0\noom_kill 0\n';
      if (path.endsWith('proc-swaps')) {
        if (swaps instanceof Error) throw swaps;
        return swaps;
      }
      throw Object.assign(new Error(`Unexpected read: ${path}`), {
        code: 'ENOENT',
      });
    },
    async makeDirectory() {},
    async writeText(path) {
      if (path.endsWith('memory.swap.max')) {
        throw Object.assign(new Error('swap controller missing'), {
          code: 'ENOENT',
        });
      }
      if (options.missingPidsControl && path.endsWith('pids.max')) {
        throw Object.assign(new Error('pids controller missing'), {
          code: 'ENOENT',
        });
      }
    },
    async removeDirectory() {},
  };
}

describe('SupplierDocumentExtractionService', () => {
  let validPng: Buffer;
  let validJpeg: Buffer;
  let validWebp: Buffer;
  beforeAll(async () => {
    const source = {
      create: {
        width: 20,
        height: 10,
        channels: 3 as const,
        background: '#336699',
      },
    };
    validPng = await sharp(source).png().toBuffer();
    validJpeg = await sharp(source).jpeg().toBuffer();
    validWebp = await sharp(source).webp().toBuffer();
  });
  const pdfParser: SupplierPdfParser = {
    async getInfo(buffer) {
      const count = Number(
        buffer.toString('binary').match(/\/Count (\d+)/)?.[1] ?? 1,
      );
      return { total: count };
    },
    async getText(buffer) {
      const source = buffer.toString('binary');
      const text = source.match(/\((Supplier[^)]*)\) Tj/)?.[1] ?? '';
      const total = Number(source.match(/\/Count (\d+)/)?.[1] ?? 1);
      return { total, text };
    },
  };
  const service = new SupplierDocumentExtractionService(pdfParser);

  it.each([
    ['quote.txt', 'text/plain', Buffer.from('SKU-1 10 PCS USD 5')],
    ['quote.csv', 'text/csv', Buffer.from('sku,qty,price\nSKU-1,10,5')],
    ['quote.pdf', 'application/pdf', pdf(1, true)],
  ])('validates bytes for %s', async (fileName, mimeType, buffer) => {
    await expect(
      service.validateEvidence(fileName, mimeType, buffer),
    ).resolves.toMatchObject({
      byteSize: buffer.length,
      securityStatus: 'structurally_validated',
    });
  });

  it('fully decodes valid PNG, JPEG and WEBP before structural validation', async () => {
    await expect(
      service.validateEvidence('quote.png', 'image/png', validPng),
    ).resolves.toMatchObject({
      image: { width: 20, height: 10, pixels: 200 },
    });
    await expect(
      service.validateEvidence('quote.jpg', 'image/jpeg', validJpeg),
    ).resolves.toMatchObject({
      image: { width: 20, height: 10, pixels: 200 },
    });
    await expect(
      service.validateEvidence('quote.webp', 'image/webp', validWebp),
    ).resolves.toMatchObject({
      image: { width: 20, height: 10, pixels: 200 },
    });
  });

  it.each([
    [
      'broken.png',
      'image/png',
      () => validPng.subarray(0, Math.floor(validPng.length / 2)),
    ],
    [
      'broken.jpg',
      'image/jpeg',
      () => validJpeg.subarray(0, Math.floor(validJpeg.length / 2)),
    ],
    [
      'broken.webp',
      'image/webp',
      () => validWebp.subarray(0, Math.floor(validWebp.length / 2)),
    ],
  ])(
    'rejects corrupt/truncated fully decoded %s',
    async (fileName, mimeType, fixture) => {
      await expect(
        service.validateEvidence(fileName, mimeType, fixture()),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'IMAGE_DECODE_FAILED' }),
      });
    },
  );

  it('validates and extracts XLSX values and cached formula results without evaluating formulas', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Offer');
    sheet.addRow(['SKU', 'Qty', 'Price']);
    sheet.addRow(['SKU-1', 10, { formula: '1+4', result: 5 }]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const validation = await service.validateEvidence(
      'quote.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    );
    const result = await service.extractNative(validation, buffer);
    expect(result).toMatchObject({
      status: 'succeeded',
      method: 'native_xlsx',
    });
    if (result.status === 'succeeded') {
      expect(result.text).toContain(
        'SKU-1\t10\t[formula Offer!C2: 1+4; cached=5]',
      );
      expect(result.segmentMetadata).toMatchObject({
        segments: expect.arrayContaining([
          expect.objectContaining({
            sheet: 'Offer',
            row: 2,
            cell: 'A2',
            kind: 'literal',
            start: result.text.indexOf('SKU-1'),
            end: result.text.indexOf('SKU-1') + 5,
          }),
          expect.objectContaining({
            sheet: 'Offer',
            row: 2,
            cell: 'C2',
            kind: 'formula',
          }),
        ]),
        formulas: [
          {
            sheet: 'Offer',
            cell: 'C2',
            formula: '1+4',
            cachedResult: '5',
          },
        ],
      });
    }
  });

  it('refuses sparse enormous XLSX row coordinates before loading the native graph', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Sparse').getCell('A200001').value = 'SKU-1';
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const validation = await service.validateEvidence(
      'sparse.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    );
    await expect(
      service.extractNative(validation, bytes),
    ).resolves.toMatchObject({
      status: 'needs_manual',
      failureCode: 'XLSX_RESOURCE_LIMIT_EXCEEDED',
    });
  });

  it('extracts thirteen populated XFD cells without materializing sparse gaps as native cells', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Sparse');
    for (let row = 1; row <= 13; row += 1)
      sheet.getCell(`XFD${row}`).value = `АБВ-${row}`;
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const validation = await service.validateEvidence(
      'sparse-columns.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    );
    const result = await service.extractNative(validation, bytes);
    expect(result).toMatchObject({
      status: 'succeeded',
      method: 'native_xlsx',
    });
    if (result.status === 'succeeded') {
      expect(result.segmentMetadata).toMatchObject({ cellCount: 13 });
      const lines = result.text.split('\n');
      expect(lines).toHaveLength(14);
      for (let row = 1; row <= 13; row += 1) {
        const quote = `АБВ-${row}`;
        expect(lines[row]).toBe('\t'.repeat(16_383) + quote);
        const segment = result.segments!.find(
          (value) => value.cell === `XFD${row}`,
        )!;
        expect(segment).toMatchObject({
          sheet: 'Sparse',
          row,
          kind: 'literal',
        });
        expect(result.text.slice(segment.start, segment.end)).toBe(quote);
      }
    }
  });

  it('preserves interior and styled trailing empty-cell separators without adding native cells', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Gaps');
    sheet.getCell('A1').value = 'SKU-1';
    sheet.getCell('C1').value = 3;
    sheet.getCell('E1').font = { bold: true };
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const validation = await service.validateEvidence(
      'gaps.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    );
    const result = await service.extractNative(validation, bytes);
    expect(result.status).toBe('succeeded');
    if (result.status === 'succeeded') {
      expect(result.text).toBe('[Sheet: Gaps]\nSKU-1\t\t3\t\t');
      expect(result.segmentMetadata).toMatchObject({ cellCount: 2 });
      const segment = result.segments!.find((value) => value.cell === 'C1')!;
      expect(result.text.slice(segment.start, segment.end)).toBe('3');
    }
  });

  it('stops sparse XLSX traversal as soon as separators exceed the native text budget', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('TextLimit');
    for (let row = 1; row <= 130; row += 1)
      sheet.getCell(`XFD${row}`).value = 'SKU-1';
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const validation = await service.validateEvidence(
      'sparse-limit.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    );
    // Keep this hostile regression bounded even if includeEmpty is restored:
    // the real library still runs, but the test refuses >200k getCell calls.
    const prototype = Object.getPrototypeOf(sheet.getRow(1)) as ExcelJS.Row;
    const originalGetCell = prototype.getCell;
    let requestedCells = 0;
    const guard = jest.spyOn(prototype, 'getCell').mockImplementation(function (
      this: ExcelJS.Row,
      column: number | string,
    ) {
      requestedCells += 1;
      if (requestedCells > 200_000)
        throw new Error(
          'Regression attempted to expand more than 200k native cells',
        );
      return originalGetCell.call(this, column);
    });
    try {
      await expect(
        service.extractNative(validation, bytes),
      ).resolves.toMatchObject({
        status: 'needs_manual',
        failureCode: 'EXTRACTED_TEXT_LIMIT_EXCEEDED',
      });
    } finally {
      guard.mockRestore();
    }
  });

  it('preserves exact UTF-16 page offsets through PDF trim without inventing unknown coordinates', async () => {
    const parser: SupplierPdfParser = {
      getInfo: async () => ({ total: 2 }),
      getText: async () => ({
        total: 2,
        text: '  Product АБВ-12 quantity 3\nProduct אבג-34 quantity 5  ',
        segments: [
          { start: 0, end: 27, page: 1, kind: 'literal' },
          { start: 28, end: 55, page: 2, kind: 'literal' },
        ],
      }),
    };
    const native = new SupplierDocumentExtractionService(parser);
    const bytes = pdf(2, true);
    const result = await native.extractNative(
      await native.validateEvidence('quote.pdf', 'application/pdf', bytes),
      bytes,
    );
    expect(result.status).toBe('succeeded');
    if (result.status === 'succeeded') {
      expect(result.segments?.[0]).toMatchObject({
        start: 0,
        end: 25,
        page: 1,
      });
      expect(result.segments?.[1]?.end).toBe(result.text.length);
    }
  });

  it('extracts genuine non-Latin PDF text and real page segments through the bounded child', async () => {
    const native = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox(),
    );
    const bytes = unicodeTextPdf();
    const result = await native.extractNative(
      await native.validateEvidence('unicode.pdf', 'application/pdf', bytes),
      bytes,
    );
    expect(result.status).toBe('succeeded');
    if (result.status === 'succeeded') {
      expect(result.text).toContain('АБВ-12 quantity 3');
      expect(result.segments).toEqual([
        { start: 0, end: result.text.length, page: 1, kind: 'literal' },
      ]);
      expect(
        result.text.slice(result.segments![0]!.start, result.segments![0]!.end),
      ).toBe('Supplier АБВ-12 quantity 3 PCS');
    }
  }, 30_000);

  it('cancels queued PDF work promptly and kills active children before releasing their slots', async () => {
    const controller = new AbortController();
    const children: Array<{ killed: boolean }> = [];
    const cleanup = jest.fn().mockResolvedValue(undefined);
    const spawner = jest.fn(() => {
      const child = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      );
      children.push(child);
      return child;
    });
    const native = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox({ cleanup }),
      10_000,
      spawner,
    );
    const bytes = pdf(1, true);
    const active1 = native.validateEvidence(
      'one.pdf',
      'application/pdf',
      bytes,
      { signal: controller.signal },
    );
    const active2 = native.validateEvidence(
      'two.pdf',
      'application/pdf',
      bytes,
      { signal: controller.signal },
    );
    await new Promise((resolve) => setImmediate(resolve));
    const queuedController = new AbortController();
    const queued = native.validateEvidence(
      'three.pdf',
      'application/pdf',
      bytes,
      { signal: queuedController.signal },
    );
    queuedController.abort();
    await expect(queued).resolves.toMatchObject({
      manualReason: 'PDF_RESOURCE_LIMIT_EXCEEDED',
    });
    expect(spawner).toHaveBeenCalledTimes(2);
    controller.abort();
    await Promise.all([active1, active2]);
    expect(children.every((child) => child.killed)).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['quote.svg', 'image/svg+xml', Buffer.from('<svg/>')],
    ['quote.html', 'text/html', Buffer.from('<html/>')],
    ['quote.zip', 'application/zip', Buffer.from('PK')],
    [
      'quote.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      Buffer.from('PK'),
    ],
    ['quote.xls', 'application/vnd.ms-excel', Buffer.from('xls')],
    ['quote.gif', 'image/gif', Buffer.from('GIF89a')],
    ['quote.tiff', 'image/tiff', Buffer.from('II')],
  ])('rejects unsupported %s', async (fileName, mimeType, buffer) => {
    await expect(
      service.validateEvidence(fileName, mimeType, buffer),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects extension/MIME and magic mismatches', async () => {
    await expect(
      service.validateEvidence('quote.pdf', 'image/png', png()),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.validateEvidence(
        'quote.pdf',
        'application/pdf',
        Buffer.from('not a pdf'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects decoded images above 20MP', async () => {
    await expect(
      service.validateEvidence('huge.png', 'image/png', png(5000, 5000)),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IMAGE_PIXEL_LIMIT_EXCEEDED' }),
    });
  });

  it('marks encrypted and over-50-page PDFs for explicit manual handling', async () => {
    const encrypted = Buffer.concat([
      Buffer.from('%PDF-1.4\n/Encrypt '),
      Buffer.alloc(10),
    ]);
    await expect(
      service.validateEvidence('locked.pdf', 'application/pdf', encrypted),
    ).resolves.toMatchObject({
      manualReason: 'PDF_ENCRYPTED',
    });
    await expect(
      service.validateEvidence('long.pdf', 'application/pdf', pdf(51)),
    ).resolves.toMatchObject({
      pageCount: 51,
      manualReason: 'PDF_PAGE_LIMIT_EXCEEDED',
    });
  });

  it('routes image and scanned PDF to OCR, but uses meaningful PDF text natively', async () => {
    const imageValidation = await service.validateEvidence(
      'quote.png',
      'image/png',
      validPng,
    );
    await expect(
      service.extractNative(imageValidation, validPng),
    ).resolves.toMatchObject({
      status: 'needs_ocr',
    });
    const scanned = pdf(1, false);
    const scannedValidation = await service.validateEvidence(
      'scan.pdf',
      'application/pdf',
      scanned,
    );
    await expect(
      service.extractNative(scannedValidation, scanned),
    ).resolves.toMatchObject({
      status: 'needs_ocr',
    });
    const textPdf = pdf(1, true);
    const textValidation = await service.validateEvidence(
      'text.pdf',
      'application/pdf',
      textPdf,
    );
    await expect(
      service.extractNative(textValidation, textPdf),
    ).resolves.toMatchObject({
      status: 'succeeded',
      method: 'native_pdf_text',
    });
  });

  it('requires strict UTF-8 and never silently truncates oversized extraction', async () => {
    await expect(
      service.validateEvidence(
        'quote.txt',
        'text/plain',
        Buffer.from([0xc3, 0x28]),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEXT_INVALID_UTF8' }),
    });
    const validation: SupplierEvidenceValidation = {
      format: 'txt',
      detectedMimeType: 'text/plain',
      byteSize: SUPPLIER_EVIDENCE_MAX_TEXT_CHARS + 1,
      byteHash: 'hash',
      securityStatus: 'structurally_validated',
    };
    await expect(
      service.extractNative(
        validation,
        Buffer.alloc(SUPPLIER_EVIDENCE_MAX_TEXT_CHARS + 1, 'a'),
      ),
    ).resolves.toMatchObject({
      status: 'needs_manual',
      failureCode: 'EXTRACTED_TEXT_LIMIT_EXCEEDED',
    });
  });

  it('fails closed before production-chain parsing when a hard PDF sandbox is unavailable', async () => {
    const hostile = compressedTextPdf(
      SUPPLIER_EVIDENCE_MAX_TEXT_CHARS + 100_000,
    );
    expect(hostile.length).toBeLessThan(25_000);
    const realParserService = new SupplierDocumentExtractionService();
    const previousRoot = process.env.SUPPLIER_PDF_CGROUP_ROOT;
    process.env.SUPPLIER_PDF_CGROUP_ROOT = '__missing_pdf_cgroup_root__';
    try {
      await expect(
        realParserService.validateEvidence(
          'hostile.pdf',
          'application/pdf',
          hostile,
        ),
      ).resolves.toMatchObject({
        format: 'pdf',
        manualReason: 'PDF_SANDBOX_UNAVAILABLE',
      });
    } finally {
      if (previousRoot === undefined)
        delete process.env.SUPPLIER_PDF_CGROUP_ROOT;
      else process.env.SUPPLIER_PDF_CGROUP_ROOT = previousRoot;
    }
  }, 20_000);

  it.each([
    [
      'active',
      'Filename Type Size Used Priority\n/dev/zram0 partition 1048572 0 100',
    ],
    ['unknown', new Error('/proc/swaps unavailable')],
  ])(
    'does not spawn a PDF parser when memory.swap.max is missing and host swap is %s',
    async (_state, swaps) => {
      const provider = new LinuxCgroupPdfSandboxProvider({
        platform: 'linux',
        root: '/test-cgroup',
        swapsPath: '/test-proc-swaps',
        io: missingSwapControlIo(swaps),
      });
      let spawnCalls = 0;
      const neverSpawn: SupplierPdfChildSpawner = () => {
        spawnCalls += 1;
        throw new Error('PDF child must not spawn');
      };
      const boundedService = new SupplierDocumentExtractionService(
        undefined,
        provider,
        1_000,
        neverSpawn,
      );

      await expect(
        boundedService.validateEvidence(
          'quote.pdf',
          'application/pdf',
          pdf(1, true),
        ),
      ).resolves.toMatchObject({
        manualReason: 'PDF_SANDBOX_UNAVAILABLE',
      });
      expect(spawnCalls).toBe(0);
    },
  );

  it('allows a missing swap control only with an unambiguous no-active-swap proof', async () => {
    const provider = new LinuxCgroupPdfSandboxProvider({
      platform: 'linux',
      root: '/test-cgroup',
      swapsPath: '/test-proc-swaps',
      io: missingSwapControlIo('Filename Type Size Used Priority\n'),
    });
    const lease = await provider.create();
    expect(lease).not.toBeNull();
    await lease?.cleanup();
  });

  it('fails closed when the hard PDF child-process cap is unavailable', async () => {
    const provider = new LinuxCgroupPdfSandboxProvider({
      platform: 'linux',
      root: '/test-cgroup',
      swapsPath: '/test-proc-swaps',
      io: missingSwapControlIo('Filename Type Size Used Priority\n', {
        missingPidsControl: true,
      }),
    });
    await expect(provider.create()).resolves.toBeNull();
  });

  it('bounds hostile compressed text through the full configured PDF chain', async () => {
    const hostile = compressedTextPdf(
      SUPPLIER_EVIDENCE_MAX_TEXT_CHARS + 100_000,
    );
    const boundedService = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox(),
    );
    const validation = await boundedService.validateEvidence(
      'hostile.pdf',
      'application/pdf',
      hostile,
    );
    expect(validation).toMatchObject({ pageCount: 1 });
    await expect(
      boundedService.extractNative(validation, hostile),
    ).resolves.toMatchObject({
      status: 'needs_manual',
      method: 'native_pdf_text',
      failureCode: 'PDF_RESOURCE_LIMIT_EXCEEDED',
    });
  }, 20_000);

  it('kills timed-out PDF workers, awaits closure and cleans up the sandbox', async () => {
    let cleanedUp = false;
    const timedOutService = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox({
        attach: () => new Promise<void>(() => undefined),
        async cleanup() {
          cleanedUp = true;
        },
      }),
      50,
    );

    await expect(
      timedOutService.validateEvidence(
        'timeout.pdf',
        'application/pdf',
        pdf(1, true),
      ),
    ).resolves.toMatchObject({
      manualReason: 'PDF_RESOURCE_LIMIT_EXCEEDED',
    });
    expect(cleanedUp).toBe(true);
  }, 10_000);

  it('returns a controlled validation error for malformed sandboxed PDF parser output', async () => {
    const boundedService = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox(),
    );
    await expect(
      boundedService.validateEvidence(
        'broken.pdf',
        'application/pdf',
        Buffer.from('%PDF-1.4\nnot-a-document', 'binary'),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PDF_INVALID' }),
    });
  }, 10_000);

  it('preserves valid native-text and scanned-PDF routing with the bounded real parser', async () => {
    const realParserService = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox(),
    );
    const nativePdf = pdf(1, true);
    const scannedPdf = pdf(1, false);
    const baseValidation: SupplierEvidenceValidation = {
      format: 'pdf',
      detectedMimeType: 'application/pdf',
      byteSize: nativePdf.length,
      byteHash: 'real-parser-pdf',
      securityStatus: 'structurally_validated',
      pageCount: 1,
    };

    await expect(
      realParserService.extractNative(baseValidation, nativePdf),
    ).resolves.toMatchObject({
      status: 'succeeded',
      method: 'native_pdf_text',
    });
    await expect(
      realParserService.extractNative(
        { ...baseValidation, byteSize: scannedPdf.length },
        scannedPdf,
      ),
    ).resolves.toMatchObject({
      status: 'needs_ocr',
      method: 'openai_ocr',
    });
  }, 20_000);

  it('maps a real 51-page bounded-parser result to the page-limit reason', async () => {
    const boundedService = new SupplierDocumentExtractionService(
      undefined,
      testPdfSandbox(),
    );
    await expect(
      boundedService.validateEvidence(
        'long-real.pdf',
        'application/pdf',
        pdf(51),
      ),
    ).resolves.toMatchObject({
      manualReason: 'PDF_PAGE_LIMIT_EXCEEDED',
    });
  }, 20_000);

  it('rejects suspicious XLSX decompression metadata', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Offer').addRow(['SKU-1']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const central = buffer.indexOf(Buffer.from('504b0102', 'hex'));
    expect(central).toBeGreaterThan(0);
    buffer.writeUInt32LE(101 * 1024 * 1024, central + 24);
    await expect(
      service.validateEvidence(
        'quote.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'XLSX_ZIP_BOMB_RISK' }),
    });
  });

  it('rejects a forged-metadata XLSX whose real DEFLATE output exceeds 100MB', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Offer').addRow(['SKU-1']);
    const normal = Buffer.from(await workbook.xlsx.writeBuffer());
    const forged = appendForgedZipBomb(normal);
    expect(forged.length).toBeLessThan(150_000);
    await expect(
      service.validateEvidence(
        'quote.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        forged,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'XLSX_ZIP_BOMB_RISK' }),
    });
  }, 60_000);
});
