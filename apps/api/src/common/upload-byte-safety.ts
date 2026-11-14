import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { admitBoundedOfficeZip } from './bounded-xlsx-admission';

const MAX_IMAGE_PIXELS = 268_402_689;
const CFB_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const FREE = 0xffffffff;
const END = 0xfffffffe;

function invalid(message = 'File bytes do not match the declared format'): never {
  throw new BadRequestException(message);
}

/** CFB envelope/stream identity only; encrypted Office remains opaque. */
function compoundOfficeStreams(buffer: Buffer): Set<string> {
  if (buffer.length < 512 || !buffer.subarray(0, 8).equals(CFB_SIGNATURE)) invalid();
  const version = buffer.readUInt16LE(26);
  const shift = buffer.readUInt16LE(30);
  if ((version !== 3 && version !== 4) || shift !== (version === 3 ? 9 : 12) || buffer.readUInt16LE(32) !== 6)
    invalid('Invalid Office compound header');
  const sectorBytes = 2 ** shift;
  if (buffer.length < sectorBytes * 2 || buffer.length % sectorBytes !== 0) invalid('Truncated Office compound file');
  const sectorCount = buffer.length / sectorBytes - 1;
  const fatCount = buffer.readUInt32LE(44);
  const difatCount = buffer.readUInt32LE(72);
  const miniFatCount = buffer.readUInt32LE(64);
  if (!fatCount || fatCount > sectorCount || difatCount > sectorCount || miniFatCount > sectorCount)
    invalid('Office compound allocation exceeds file bytes');
  const occupied = new Set<number>();
  function sector(id: number): Buffer {
    if (!Number.isInteger(id) || id < 0 || id >= sectorCount) invalid('Truncated Office compound sector');
    return buffer.subarray((id + 1) * sectorBytes, (id + 2) * sectorBytes);
  }
  function ownSector(id: number): Buffer {
    const bytes = sector(id);
    if (occupied.has(id)) invalid('Cyclic or overlapping Office compound allocation');
    occupied.add(id);
    return bytes;
  }
  const fatSectors: number[] = [];
  function fatAddress(id: number): void {
    if (id !== FREE) { ownSector(id); fatSectors.push(id); }
  }
  for (let offset = 76; offset < 512; offset += 4) fatAddress(buffer.readUInt32LE(offset));
  let difat = buffer.readUInt32LE(68);
  for (let index = 0; index < difatCount; index += 1) {
    const bytes = ownSector(difat);
    for (let offset = 0; offset < sectorBytes - 4; offset += 4) fatAddress(bytes.readUInt32LE(offset));
    difat = bytes.readUInt32LE(sectorBytes - 4);
  }
  if ((difat !== END && difat !== FREE) || fatSectors.length !== fatCount) invalid('Invalid Office compound FAT');
  function fatNext(id: number): number {
    const table = fatSectors[Math.floor(id / (sectorBytes / 4))];
    if (table === undefined) invalid('Office compound FAT is truncated');
    return sector(table).readUInt32LE((id % (sectorBytes / 4)) * 4);
  }
  function chain(start: number, size?: number): number[] {
    const ids: number[] = [];
    if (size === 0) return ids;
    for (let id = start; id !== END;) {
      ownSector(id); ids.push(id); id = fatNext(id);
    }
    if (size !== undefined && ids.length !== Math.ceil(size / sectorBytes)) invalid('Office compound stream is truncated');
    return ids;
  }
  const directory = chain(buffer.readUInt32LE(48));
  if (!directory.length) invalid('Office compound directory is missing');
  const directoryCount = directory.length * sectorBytes / 128;
  function entry(id: number) {
    if (!Number.isInteger(id) || id < 0 || id >= directoryCount) invalid('Invalid Office compound directory link');
    const bytes = sector(directory[Math.floor(id / (sectorBytes / 128))]!);
    const offset = (id % (sectorBytes / 128)) * 128;
    const nameBytes = bytes.readUInt16LE(offset + 64);
    if (nameBytes < 2 || nameBytes > 64 || nameBytes % 2 || bytes.readUInt16LE(offset + nameBytes - 2) !== 0)
      invalid('Invalid Office compound stream name');
    const size = version === 3 ? bytes.readUInt32LE(offset + 120) : Number(bytes.readBigUInt64LE(offset + 120));
    if (!Number.isSafeInteger(size) || size > buffer.length) invalid('Office compound stream size exceeds file bytes');
    return { name: bytes.toString('utf16le', offset, offset + nameBytes - 2).toLowerCase(),
      type: bytes[offset + 66], left: bytes.readUInt32LE(offset + 68), right: bytes.readUInt32LE(offset + 72),
      child: bytes.readUInt32LE(offset + 76), start: bytes.readUInt32LE(offset + 116), size };
  }
  const root = entry(0);
  if (root.type !== 5) invalid('Office compound root is missing');
  chain(root.start, root.size);
  const miniFat = miniFatCount ? chain(buffer.readUInt32LE(60), miniFatCount * sectorBytes) : [];
  const occupiedMini = new Set<number>();
  function miniChain(start: number, size: number): void {
    let remaining = size;
    let id = start;
    while (remaining > 0) {
      if (id >= root.size / 64 || id * 64 + Math.min(remaining, 64) > root.size || occupiedMini.has(id))
        invalid('Truncated or cyclic Office mini stream');
      occupiedMini.add(id);
      const table = miniFat[Math.floor(id / (sectorBytes / 4))];
      if (table === undefined) invalid('Office mini FAT is missing');
      id = sector(table).readUInt32LE((id % (sectorBytes / 4)) * 4);
      remaining -= Math.min(remaining, 64);
    }
    if (id !== END) invalid('Invalid Office mini stream length');
  }
  const seen = new Set<number>([0]);
  const stack = root.child === FREE ? [] : [{ id: root.child, rootChild: true }];
  const streams = new Set<string>();
  while (stack.length) {
    const node = stack.pop()!;
    if (seen.has(node.id)) invalid('Cyclic Office directory graph');
    seen.add(node.id);
    const item = entry(node.id);
    if (item.type !== 1 && item.type !== 2) invalid('Invalid Office directory entry');
    if (item.left !== FREE) stack.push({ id: item.left, rootChild: node.rootChild });
    if (item.right !== FREE) stack.push({ id: item.right, rootChild: node.rootChild });
    if (item.type === 1 && item.child !== FREE) stack.push({ id: item.child, rootChild: false });
    if (item.type === 2 && item.size > 0) {
      if (item.size >= 4096) chain(item.start, item.size); else miniChain(item.start, item.size);
      if (node.rootChild) streams.add(item.name);
    }
  }
  return streams;
}

function imageSignature(buffer: Buffer, format: string): boolean {
  if (format === 'png') return buffer.subarray(0, 8).equals(PNG_SIGNATURE);
  if (format === 'jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (format === 'gif') return ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6));
  return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
}

async function rasterBytes(buffer: Buffer, format: 'png' | 'jpeg' | 'gif' | 'webp'): Promise<void> {
  if (!imageSignature(buffer, format)) invalid();
  // The inexpensive header fence prevents a forged PNG/GIF sparse graph from
  // reaching native construction; Sharp supplies codec checks for every format.
  let width: number | undefined; let height: number | undefined;
  if (format === 'png') {
    if (buffer.length < 33 || buffer.toString('ascii', 12, 16) !== 'IHDR') invalid('Truncated PNG header');
    width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20);
  } else if (format === 'gif') {
    if (buffer.length < 13) invalid('Truncated GIF header');
    width = buffer.readUInt16LE(6); height = buffer.readUInt16LE(8);
  }
  if (width !== undefined && (!width || !height || width * height > MAX_IMAGE_PIXELS)) invalid('Image pixel limit exceeded');
  try {
    const image = sharp(buffer, { failOn: 'warning', limitInputPixels: MAX_IMAGE_PIXELS, pages: 1, sequentialRead: true })
      .timeout({ seconds: 15 });
    const metadata = await image.metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height || metadata.width * metadata.height > MAX_IMAGE_PIXELS)
      invalid('Image format or pixel dimensions do not match');
    // Decode only the first frame into a bounded validation output. Original
    // upload bytes are never rewritten, transcoded or returned from this gate.
    await image.resize(1, 1, { fit: 'fill' }).png().toBuffer();
  } catch { invalid('Image bytes cannot be decoded safely'); }
}

function textBytes(buffer: Buffer): void {
  let text: string;
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    if (buffer.length % 2) invalid('Truncated UTF16 text');
    text = buffer.subarray(2).toString('utf16le');
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    if (buffer.length % 2) invalid('Truncated UTF16 text');
    text = Buffer.from(buffer.subarray(2)).swap16().toString('utf16le');
  } else {
    // Single-byte legacy text remains admissible; no supplier UTF8 restriction.
    text = buffer.toString('latin1');
  }
  if (/[\x00-\x08\x0e-\x1f\x7f]/.test(text)) invalid('File contains binary bytes rather than text');
}

function svgEnvelope(buffer: Buffer): void {
  textBytes(buffer);
  const text = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe
    ? buffer.subarray(2).toString('utf16le')
    : buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff
      ? Buffer.from(buffer.subarray(2)).swap16().toString('utf16le') : buffer.toString('utf8').replace(/^\ufeff/, '');
  let cursor = 0;
  while (cursor < text.length) {
    while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor += 1;
    if (text.startsWith('<!--', cursor) || text.startsWith('<?', cursor)) {
      const marker = text.startsWith('<!--', cursor) ? '-->' : '?>';
      const end = text.indexOf(marker, cursor + 2);
      if (end < 0) invalid('Truncated SVG envelope');
      cursor = end + marker.length; continue;
    }
    if (text.startsWith('<!DOCTYPE', cursor)) {
      let quote: string | undefined; let brackets = 0; let end = cursor + 9;
      for (; end < text.length; end += 1) {
        const char = text[end];
        if (quote) { if (char === quote) quote = undefined; }
        else if (char === '"' || char === "'") quote = char;
        else if (char === '[') brackets += 1;
        else if (char === ']') brackets -= 1;
        else if (char === '>' && brackets === 0) break;
      }
      if (end === text.length) invalid('Truncated SVG declaration');
      cursor = end + 1; continue;
    }
    break;
  }
  if (!/^<(?:[^\s<>/:]+:)?svg(?=[\s/>])/.test(text.slice(cursor))) invalid();
}

/** Family/codec/container admission, not antivirus or PDF/SVG sanitization. */
export async function assertUploadBytesSafe(file: Express.Multer.File, maxBytes: number): Promise<void> {
  if (!file || typeof file.originalname !== 'string' || !Buffer.isBuffer(file.buffer)
    || !Number.isSafeInteger(file.size) || file.size < 1 || file.size !== file.buffer.length || file.size > maxBytes)
    invalid('Actual upload bytes and declared size must match within the file limit');
  const buffer = file.buffer;
  const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLowerCase();
  const raster: Readonly<Record<string, 'png' | 'jpeg' | 'gif' | 'webp'>> = {
    '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp',
  };
  if (raster[extension]) return rasterBytes(buffer, raster[extension]);
  if (extension === '.txt' || extension === '.csv' || extension === '.md') return textBytes(buffer);
  if (extension === '.svg') return svgEnvelope(buffer);
  if (extension === '.pdf') {
    const header = buffer.indexOf(Buffer.from('%PDF-'));
    if (header < 0 || header >= 1024 || !/^%PDF-\d\.\d(?:[\s]|$)/.test(buffer.toString('latin1', header, header + 16))
      || !buffer.subarray(Math.max(0, buffer.length - 4096)).includes(Buffer.from('%%EOF')))
      invalid('Truncated or mismatched PDF envelope');
    return;
  }
  const officePart: Readonly<Record<string, 'word/document.xml' | 'xl/workbook.xml' | 'ppt/presentation.xml'>> = {
    '.docx': 'word/document.xml', '.xlsx': 'xl/workbook.xml', '.pptx': 'ppt/presentation.xml',
  };
  if (buffer.subarray(0, 8).equals(CFB_SIGNATURE)) {
    const streams = compoundOfficeStreams(buffer);
    const legacy: Readonly<Record<string, readonly string[]>> = {
      '.doc': ['worddocument'], '.xls': ['workbook', 'book'], '.ppt': ['powerpoint document'],
    };
    if (legacy[extension]?.some((name) => streams.has(name))) return;
    if (officePart[extension] && streams.has('encryptioninfo') && streams.has('encryptedpackage')) return;
    invalid('Office compound family does not match the file extension');
  }
  if (officePart[extension]) {
    await admitBoundedOfficeZip(buffer, { uploadBytes: maxBytes, zipEntries: 2000,
      expandedBytes: 100 * 1024 * 1024, expansionRatio: 100 }, officePart[extension],
    (message) => new BadRequestException(message));
    return;
  }
  invalid();
}
