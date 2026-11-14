import { BadRequestException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { assertUploadBytesSafe } from './upload-byte-safety';

jest.mock('sharp', () => {
  const native = jest.requireActual<typeof import('sharp')>('sharp');
  return jest.fn((buffer: Buffer, options: import('sharp').SharpOptions) => native(buffer, options));
});
const corpus = path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat');
const maxBytes = 25 * 1024 * 1024;
function bytes(name: string): Buffer { return fs.readFileSync(path.join(corpus, name)); }
function file(name: string, buffer = bytes(name)): Express.Multer.File {
  return { originalname: name, buffer, size: buffer.length, mimetype: 'application/octet-stream' } as Express.Multer.File;
}
function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
// Tiny owned ZIP envelopes test bounds/integrity, not Office native readability.
function zip(entries: Array<{ name: string; data: Buffer; declared?: number; deflate?: boolean; crc?: number }>): Buffer {
  const locals: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name); const packed = entry.deflate ? deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30 + name.length); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8); local.writeUInt32LE(entry.crc ?? crc32(entry.data), 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(entry.declared ?? entry.data.length, 22);
    local.writeUInt16LE(name.length, 26); name.copy(local, 30);
    const row = Buffer.alloc(46 + name.length); row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6);
    row.writeUInt16LE(entry.deflate ? 8 : 0, 10); row.writeUInt32LE(entry.crc ?? crc32(entry.data), 16);
    row.writeUInt32LE(packed.length, 20); row.writeUInt32LE(entry.declared ?? entry.data.length, 24);
    row.writeUInt16LE(name.length, 28); row.writeUInt32LE(offset, 42); name.copy(row, 46);
    locals.push(local, packed); central.push(row); offset += local.length + packed.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const markers = [{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
  { name: 'word/document.xml', data: Buffer.from('<document/>') }];

describe('Shared upload byte family/codec/container admission', () => {
  beforeEach(() => jest.clearAllMocks());
  it.each(['sample.pdf', 'legacy.doc', 'legacy.xls', 'legacy.ppt', 'encrypted.xlsx', 'sample.docx', 'sample.xlsx', 'sample.pptx',
    'stored-order.docx', 'small.png', 'small.jpg', 'small.gif', 'small.webp', 'large-compatible.png',
    'bom-utf16.txt', 'legacy-cp1251.txt', 'bom-utf8.csv', 'sample.md', 'sample.svg'])('preserves frozen corpus %s exactly', async (name) => {
    const upload = file(name); const original = Buffer.from(upload.buffer); Object.freeze(upload);
    await expect(assertUploadBytesSafe(upload, maxBytes)).resolves.toBeUndefined(); expect(upload.buffer).toEqual(original);
  });
  it.each(['small.png', 'small.jpg', 'small.gif', 'small.webp'])('uses the actual bounded native %s decoder', async (name) => {
    await assertUploadBytesSafe(file(name), maxBytes);
    expect(sharp).toHaveBeenCalledTimes(1);
    expect(sharp).toHaveBeenCalledWith(expect.any(Buffer), { failOn: 'warning', limitInputPixels: 268_402_689, pages: 1, sequentialRead: true });
  });
  it('refuses a sparse oversized PNG before native construction', async () => {
    const buffer = bytes('small.png'); buffer.writeUInt32BE(268_402_690, 16); buffer.writeUInt32BE(1, 20);
    await expect(assertUploadBytesSafe(file('sparse.png', buffer), maxBytes)).rejects.toBeInstanceOf(BadRequestException);
    expect(sharp).not.toHaveBeenCalled();
  });
  it.each(['small.png', 'small.jpg', 'small.gif', 'small.webp'])('refuses truncated %s through the codec gate', async (name) => {
    const buffer = bytes(name).subarray(0, name.endsWith('.png') ? 33 : 12);
    await expect(assertUploadBytesSafe(file(name, buffer), maxBytes)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('requires actual integer size equality and the caller byte cap', async () => {
    const upload = file('sample.pdf');
    for (const size of [0, 1, NaN, Infinity, upload.size + 1, '420']) {
      await expect(assertUploadBytesSafe({ ...upload, size } as Express.Multer.File, maxBytes)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(assertUploadBytesSafe(upload, upload.size - 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(sharp).not.toHaveBeenCalled();
  });
  it.each(['.docx', '.xlsx', '.pptx'])('preserves encrypted opaque Office %s without native parsing', async (extension) => {
    await assertUploadBytesSafe(file(`opaque${extension}`, bytes('encrypted.xlsx')), maxBytes);
    expect(sharp).not.toHaveBeenCalled();
  });
  it('rejects a malformed CFB directory pointer within bounded own bytes', async () => {
    const buffer = bytes('legacy.doc'); buffer.writeUInt32LE(0xfffffff0, 48);
    await expect(assertUploadBytesSafe(file('broken.doc', buffer), maxBytes)).rejects.toBeInstanceOf(BadRequestException);
    expect(sharp).not.toHaveBeenCalled();
  });
  it('accepts the PDF header after a UTF8 BOM while retaining original bytes', async () => {
    const buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes('sample.pdf')]);
    await assertUploadBytesSafe(file('sample.pdf', buffer), maxBytes); expect(buffer.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  });
  it('preserves passive SVG XML prolog/doctype and avoids raster parsing', async () => {
    const buffer = Buffer.from('<?xml version="1.0"?><!--source--><!DOCTYPE svg [<!ENTITY label "drawing">]><svg xmlns="http://www.w3.org/2000/svg"/>');
    await assertUploadBytesSafe(file('drawing.svg', buffer), maxBytes); expect(sharp).not.toHaveBeenCalled();
  });
  it('preserves UTF16BE text without a strict UTF8 policy', async () => {
    const buffer = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('שלום text', 'utf16le').swap16()]);
    await assertUploadBytesSafe(file('notes.txt', buffer), maxBytes);
  });
  it.each([
    ['forged actual inflation', () => zip([...markers, { name: 'word/media/fixture', data: Buffer.alloc(200_000, 'A'), deflate: true, declared: 1 }])],
    ['declared expansion ratio', () => zip([...markers, { name: 'word/media/fixture', data: Buffer.alloc(200_000, 'A'), deflate: true }])],
    ['declared expanded byte ceiling', () => zip([...markers, { name: 'word/media/fixture', data: Buffer.from('x'), declared: 100 * 1024 * 1024 + 1 }])],
    ['entry-count ceiling', () => zip([...markers, ...Array.from({ length: 1999 }, (_, index) => ({ name: `word/media/${index}`, data: Buffer.alloc(0) }))])],
    ['actual CRC mismatch', () => zip([...markers, { name: 'word/media/fixture', data: Buffer.from('original'), crc: 0 }])],
    ['unsafe ZIP entry path', () => zip([...markers, { name: '../outside', data: Buffer.from('x') }])],
  ] as const)('rejects %s before any unbounded Office model', async (_name, make) => {
    await expect(assertUploadBytesSafe(file('unsafe.docx', make()), maxBytes)).rejects.toBeInstanceOf(BadRequestException);
    expect(sharp).not.toHaveBeenCalled();
  });
});
