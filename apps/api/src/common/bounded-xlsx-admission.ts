import { createInflateRaw } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';

export interface BoundedXlsxLimits {
  readonly uploadBytes: number;
  readonly rows: number;
  readonly columns: number;
  readonly cells: number;
  readonly zipEntries: number;
  readonly expandedBytes: number;
  readonly expansionRatio: number;
}

/** Shared preflight for the two XLSX import callers; never creates a native graph. */
export async function admitBoundedXlsx(
  buffer: Buffer,
  limits: BoundedXlsxLimits,
  refusal: (message: string) => Error,
): Promise<void> {
  return admitOfficeContainer(buffer, limits, refusal, 'xl/workbook.xml', true);
}

/** Same ZIP envelope without XLSX native-model allocation or coordinate policy. */
export async function admitBoundedOfficeZip(
  buffer: Buffer,
  limits: Pick<BoundedXlsxLimits, 'uploadBytes' | 'zipEntries' | 'expandedBytes' | 'expansionRatio'>,
  familyPart: 'word/document.xml' | 'xl/workbook.xml' | 'ppt/presentation.xml',
  refusal: (message: string) => Error,
): Promise<void> {
  return admitOfficeContainer(buffer, { ...limits, rows: 0, columns: 0, cells: 0 },
    (message) => refusal(message.replace(/XLSX/g, 'Office')), familyPart, false);
}

/** DOCX-only visitor. The established XLSX/Office entry points keep their policy. */
export async function visitBoundedDocxZip(
  buffer: Buffer,
  limits: Pick<BoundedXlsxLimits, 'uploadBytes' | 'zipEntries' | 'expandedBytes' | 'expansionRatio'>,
  refusal: (message: string) => Error,
  visitor: {
    signal?: AbortSignal;
    deadline: number;
    xmlPartBytes: number;
    isXmlPart(name: string): boolean;
    visit(name: string, bytes: Buffer): Promise<void>;
  },
): Promise<void> {
  return admitOfficeContainer(buffer, { ...limits, rows: 0, columns: 0, cells: 0 },
    refusal, 'word/document.xml', false, visitor);
}

async function admitOfficeContainer(
  buffer: Buffer,
  limits: BoundedXlsxLimits,
  refusal: (message: string) => Error,
  familyPart: string,
  inspectModels: boolean,
  docx?: {
    signal?: AbortSignal;
    deadline: number;
    xmlPartBytes: number;
    isXmlPart(name: string): boolean;
    visit(name: string, bytes: Buffer): Promise<void>;
  },
): Promise<void> {
  function invalid(message: string): never {
    throw refusal(message);
  }
  function checkDocxBudget(): void {
    if (docx && (docx.signal?.aborted || performance.now() >= docx.deadline))
      invalid('DOCX operation budget exhausted');
  }
  checkDocxBudget();
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > limits.uploadBytes)
    invalid('XLSX upload must be present and within the byte limit');
  function columnNumber(value: string): number {
    const column = value.trim().toUpperCase();
    let number = 0;
    if (/^\d{1,5}$/.test(column)) number = Number(column);
    else if (/^[A-Z]{1,3}$/.test(column)) {
      for (const letter of column)
        number = number * 26 + letter.charCodeAt(0) - 64;
    }
    if (number < 1 || number > limits.columns) {
      invalid('Price-list column must be between A and XFD (1 and 16384)');
    }
    return number;
  }

  interface ZipEntry {
    name: string;
    crc: number;
    method: number;
    compressed: number;
    expanded: number;
    offset: number;
  }

  function admitZipEntryName(name: string, names: Set<string>): void {
    if (
      !name ||
      name.includes('\\') ||
      name.split('/').some((part) => part === '..' || part === '.') ||
      name.includes('//') ||
      name.startsWith('/') ||
      (docx && /[:\u0000-\u001f\u007f]/.test(name)) ||
      names.has(name)
    )
      invalid('Unsafe or duplicate XLSX ZIP entry name');
    names.add(name);
  }

  function zipFilenameCrc32(bytes: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value >>> 0;
  });

  function effectiveZipEntryName(
    localName: Buffer,
    centralFlags: number,
    centralExtra: Buffer,
  ): string {
    const decodeName = (bytes: Buffer) => {
      if (!docx) return bytes.toString('utf8');
      try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return invalid('Malformed DOCX ZIP entry name encoding'); }
    };
    if ((centralFlags & 0x0800) !== 0) return decodeName(localName);
    let unicodePath: Buffer | undefined;
    // JSZip uses the last central extra field of each ID, then checks its CRC
    // against the raw local filename. Local flags/extras do not override it.
    for (let offset = 0; offset + 4 < centralExtra.length;) {
      const next = offset + 4 + centralExtra.readUInt16LE(offset + 2);
      if (next > centralExtra.length) invalid('Malformed XLSX ZIP extra field');
      if (centralExtra.readUInt16LE(offset) === 0x7075)
        unicodePath = centralExtra.subarray(offset + 4, next);
      offset = next;
    }
    if (unicodePath) {
      if (unicodePath.length === 0) invalid('Malformed ZIP Unicode Path');
      if (unicodePath[0] === 1) {
        if (unicodePath.length < 5) invalid('Malformed ZIP Unicode Path');
        if (unicodePath.readUInt32LE(1) === zipFilenameCrc32(localName))
          return decodeName(unicodePath.subarray(5));
      }
    }
    return decodeName(localName);
  }

  function zipEntries(buffer: Buffer): ZipEntry[] {
    let end = -1;
    for (
      let offset = buffer.length - 22;
      offset >= Math.max(0, buffer.length - 65_557);
      offset -= 1
    ) {
      if (
        buffer.readUInt32LE(offset) === 0x06054b50 &&
        offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length
      ) {
        end = offset;
        break;
      }
    }
    if (end < 0) invalid('XLSX ZIP directory is missing');
    const count = buffer.readUInt16LE(end + 10);
    const directorySize = buffer.readUInt32LE(end + 12);
    const directoryOffset = buffer.readUInt32LE(end + 16);
    if (
      buffer.readUInt16LE(end + 4) !== 0 ||
      buffer.readUInt16LE(end + 6) !== 0 ||
      buffer.readUInt16LE(end + 8) !== count ||
      count < 1 ||
      count > limits.zipEntries ||
      directoryOffset + directorySize !== end
    ) {
      invalid('XLSX ZIP directory exceeds limits or is malformed');
    }
    const entries: ZipEntry[] = [];
    const rawNames = new Set<string>();
    const names = new Set<string>();
    const occupied: Array<{ start: number; end: number }> = [];
    let offset = directoryOffset;
    let declaredTotal = 0;
    for (let index = 0; index < count; index += 1) {
      checkDocxBudget();
      if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50)
        invalid('Malformed XLSX ZIP entry');
      const nameLength = buffer.readUInt16LE(offset + 28);
      const next =
        offset +
        46 +
        nameLength +
        buffer.readUInt16LE(offset + 30) +
        buffer.readUInt16LE(offset + 32);
      if (next > end || (buffer.readUInt16LE(offset + 8) & 1) !== 0)
        invalid('Malformed or encrypted XLSX ZIP entry');
      const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
      const rawName = nameBytes.toString('utf8');
      admitZipEntryName(rawName, rawNames);
      const entry = {
        name: rawName,
        crc: buffer.readUInt32LE(offset + 16),
        method: buffer.readUInt16LE(offset + 10),
        compressed: buffer.readUInt32LE(offset + 20),
        expanded: buffer.readUInt32LE(offset + 24),
        offset: buffer.readUInt32LE(offset + 42),
      };
      declaredTotal += entry.expanded;
      if (
        declaredTotal > limits.expandedBytes ||
        entry.expanded >
          Math.max(entry.compressed, 1) *
            limits.expansionRatio ||
        entry.offset + 30 > directoryOffset ||
        ![0, 8].includes(entry.method)
      )
        invalid('XLSX ZIP expansion exceeds limits');
      // The native loader may use local names to classify files. Bind the two
      // headers before trusting a worksheet name or decompression method.
      if (
        buffer.readUInt32LE(entry.offset) !== 0x04034b50 ||
        (buffer.readUInt16LE(entry.offset + 6) & 1) !== 0 ||
        buffer.readUInt16LE(entry.offset + 8) !== entry.method
      )
        invalid('XLSX local ZIP header does not match');
      const localNameLength = buffer.readUInt16LE(entry.offset + 26);
      const localName = buffer.subarray(
        entry.offset + 30,
        entry.offset + 30 + localNameLength,
      );
      if (!localName.equals(nameBytes))
        invalid('XLSX local ZIP entry name does not match');
      if (docx) {
        const flags = buffer.readUInt16LE(offset + 8);
        if ((flags & ~0x080e) !== 0 || buffer.readUInt16LE(entry.offset + 6) !== flags ||
            ((flags & 8) === 0 && (
              buffer.readUInt32LE(entry.offset + 14) !== entry.crc ||
              buffer.readUInt32LE(entry.offset + 18) !== entry.compressed ||
              buffer.readUInt32LE(entry.offset + 22) !== entry.expanded)))
          invalid('DOCX local ZIP metadata does not match');
      }
      const dataOffset =
        entry.offset +
        30 +
        localNameLength +
        buffer.readUInt16LE(entry.offset + 28);
      if (dataOffset + entry.compressed > directoryOffset)
        invalid('XLSX ZIP entry is truncated');
      if (docx) {
        occupied.push({ start: entry.offset, end: dataOffset + entry.compressed });
      }
      const extraStart = offset + 46 + nameLength;
      const name = effectiveZipEntryName(
        localName,
        buffer.readUInt16LE(offset + 8),
        buffer.subarray(extraStart, extraStart + buffer.readUInt16LE(offset + 30)),
      );
      // Unsafe paths are refused rather than normalized; all admitted names
      // therefore match JSZip's resolved name consumed by native XML dispatch.
      admitZipEntryName(name, names);
      entries.push({ ...entry, name, offset: dataOffset });
      offset = next;
    }
    if (
      offset !== end ||
      !names.has('[Content_Types].xml') ||
      !names.has(familyPart)
    )
      invalid('File is not an XLSX workbook container');
    if (docx) {
      occupied.sort((a, b) => a.start - b.start);
      for (let index = 1; index < occupied.length; index++)
        if (occupied[index]!.start < occupied[index - 1]!.end)
          invalid('DOCX ZIP entries overlap');
    }
    return entries;
  }

  async function expandEntry(
    buffer: Buffer,
    entry: ZipEntry,
    remainingBytes: number,
  ): Promise<Buffer> {
    const compressed = buffer.subarray(
      entry.offset,
      entry.offset + entry.compressed,
    );
    const limit = Math.min(
      remainingBytes,
      Math.max(entry.compressed, 1) * limits.expansionRatio,
      docx?.isXmlPart(entry.name) ? docx.xmlPartBytes : Infinity,
    );
    checkDocxBudget();
    if (docx?.isXmlPart(entry.name) && entry.expanded > limit)
      invalid('DOCX XML part byte limit exceeded');
    if (entry.method === 0) {
      if (compressed.length > limit || compressed.length !== entry.expanded)
        invalid('XLSX actual expansion does not match safe limits');
      return compressed;
    }
    return new Promise((resolve, reject) => {
      const inflater = createInflateRaw();
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        docx?.signal?.removeEventListener('abort', cancel);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        chunks.length = 0;
        inflater.destroy();
        reject(error);
      };
      const cancel = () => fail(refusal('DOCX operation budget exhausted'));
      if (docx) {
        docx.signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(cancel, Math.max(1, Math.ceil(docx.deadline - performance.now())));
        if (docx.signal?.aborted) cancel();
      }
      inflater.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (docx && (docx.signal?.aborted || performance.now() >= docx.deadline)) {
          cancel();
          return;
        }
        size += chunk.length;
        if (size > limit || size > entry.expanded) {
          fail(
            refusal(
              'XLSX actual expansion exceeds safe limits',
            ),
          );
        } else chunks.push(chunk);
      });
      inflater.on('error', () =>
        fail(
          refusal(
            'XLSX ZIP entry cannot be decompressed',
          ),
        ),
      );
      inflater.on('end', () => {
        if (settled) return;
        if (docx && (docx.signal?.aborted || performance.now() >= docx.deadline)) {
          cancel();
          return;
        }
        if (size !== entry.expanded)
          fail(
            refusal(
              'XLSX expanded size does not match ZIP metadata',
            ),
          );
        else {
          settled = true;
          cleanup();
          resolve(Buffer.concat(chunks, size));
        }
      });
      if (!settled) inflater.end(compressed);
    });
  }

  function decodeXmlText(value: string): string {
    const entities: Record<string, string> = {
      amp: '&',
      quot: '"',
      apos: "'",
      lt: '<',
      gt: '>',
    };
    return value.replace(
      /&(#[xX][\da-fA-F]+|#\d+|amp|quot|apos|lt|gt);/g,
      (_, entity: string) => {
        if (entity[0] !== '#') return entities[entity]!;
        const code =
          entity.charAt(1).toLowerCase() === 'x'
            ? parseInt(entity.slice(2), 16)
            : Number(entity.slice(1));
        if (!Number.isSafeInteger(code) || code > 0x10ffff)
          invalid('Invalid XML coordinate entity');
        return String.fromCodePoint(code);
      },
    );
  }

  function xmlAttribute(attributes: string, name: string): string | undefined {
    const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, 's').exec(
      attributes,
    );
    return match ? decodeXmlText(match[2]!) : undefined;
  }

  function cellAddress(value: string): { row: number; column: number } {
    const match = /^\$?([A-Z]{1,3})\$?(\d{1,6})$/i.exec(value);
    if (!match) invalid('Invalid XLSX cell coordinate');
    const row = Number(match[2]);
    if (row < 1 || row > limits.rows)
      invalid('XLSX row coordinate exceeds limits');
    return { row, column: columnNumber(match[1]!) };
  }

  function inspectWorksheet(
    buffer: Buffer,
    budget: { rows: number; cells: number; mergedCells: number },
  ): void {
    const xml = buffer.toString('utf8');
    if (/<!DOCTYPE/i.test(xml))
      invalid('XLSX XML document types are not accepted');
    const tags =
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[\w.-]+:)?(row|c|dimension|mergeCell|col)\b([^<>]*)>/g;
    for (const tag of xml.matchAll(tags)) {
      if (!tag[1]) continue;
      const attributes = tag[2]!;
      if (tag[1] === 'row') {
        const number = xmlAttribute(attributes, 'r');
        if (
          !number ||
          !/^\d{1,6}$/.test(number) ||
          Number(number) < 1 ||
          Number(number) > limits.rows ||
          ++budget.rows > limits.rows
        )
          invalid('XLSX row coordinate/count exceeds limits');
      } else if (tag[1] === 'c') {
        const address = xmlAttribute(attributes, 'r');
        if (!address) invalid('XLSX cell coordinate is missing');
        cellAddress(address);
        if (++budget.cells > limits.cells)
          invalid('XLSX populated cell count exceeds limits');
      } else if (tag[1] === 'col') {
        for (const name of ['min', 'max']) {
          const column = xmlAttribute(attributes, name);
          if (!column) invalid('XLSX column coordinate is missing');
          columnNumber(column);
        }
      } else {
        const range = xmlAttribute(attributes, 'ref');
        if (!range) invalid('XLSX range coordinate is missing');
        const addresses = range.split(':');
        if (addresses.length > 2) invalid('Invalid XLSX range');
        const start = cellAddress(addresses[0]!);
        const end = cellAddress(addresses[1] ?? addresses[0]!);
        if (end.row < start.row || end.column < start.column)
          invalid('Invalid XLSX range order');
        if (tag[1] === 'mergeCell') {
          // ExcelJS materializes merged rectangles; sparse occupied-cell counts
          // alone do not bound that native allocation.
          budget.mergedCells +=
            (end.row - start.row + 1) * (end.column - start.column + 1);
          if (budget.mergedCells > limits.cells)
            invalid('XLSX merged cell graph exceeds limits');
        }
      }
    }
  }

  function isNativeWorksheetPart(name: string): boolean {
    // Match the installed ExcelJS xlsx.load dispatch, which is deliberately
    // unanchored. A prefixed/suffixed worksheet alias can allocate the same graph.
    return /xl\/worksheets\/sheet\d+\.xml/.test(name);
  }

  function isParsedNativeXmlPart(name: string): boolean {
    if (
      [
        '_rels/.rels',
        'xl/workbook.xml',
        'xl/_rels/workbook.xml.rels',
        'xl/sharedStrings.xml',
        'xl/styles.xml',
        'docProps/app.xml',
        'docProps/core.xml',
      ].includes(name)
    )
      return true;
    return (
      isNativeWorksheetPart(name) ||
      /xl\/worksheets\/_rels\/sheet\d+\.xml.rels/.test(name) ||
      /xl\/drawings\/[a-zA-Z0-9]+\.xml/.test(name) ||
      /xl\/comments\d+\.xml/.test(name) ||
      /xl\/tables\/table\d+\.xml/.test(name) ||
      /xl\/drawings\/_rels\/[a-zA-Z0-9]+\.xml\.rels/.test(name) ||
      /xl\/drawings\/vmlDrawing\d+\.vml/.test(name)
    );
  }

  function inspectAuxiliaryModelElements(
    buffer: Buffer,
    budget: { auxiliaryElements: number },
  ): void {
    // ExcelJS ListXform/shared-string/style parsers materialize unreferenced
    // children too (si, rich-text r, font/fill/xf, gradient stop, relationships,
    // comments, tables...). Bound their aggregate work before native loading.
    // This is a model-work ceiling, not XML sanitization or a format whitelist.
    const tags =
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<([A-Za-z_][\w:.-]*)\b[^<>]*>/g;
    for (const tag of buffer.toString('utf8').matchAll(tags)) {
      if (!tag[1]) continue;
      const name = tag[1].split(':').pop();
      // Rows/cells already have actual coordinate/count bounds. v/t are scalar
      // text leaves, bounded by actual expanded bytes rather than model arrays.
      if (name === 'row' || name === 'c' || name === 'v' || name === 't')
        continue;
      if (++budget.auxiliaryElements > limits.cells)
        invalid('XLSX auxiliary model work exceeds limits');
    }
  }

  function nativeNamedRangeAddress(
    value: string,
  ): { row: number; column: number } | null {
    // ExcelJS col-cache.decodeAddress accepts textual prefixes/suffixes, not
    // just a strict A1 regex. Mirror its character walk before bounding the
    // coordinates, so a suffix cannot bypass the native range-loop fence.
    let column = 0;
    let row = 0;
    let hasColumn = false;
    let hasRow = false;
    for (const character of value) {
      const code = character.charCodeAt(0);
      if (!hasRow && code >= 65 && code <= 90) {
        hasColumn = true;
        column = column * 26 + code - 64;
        if (column > limits.columns)
          invalid('XLSX named-range column exceeds limits');
      } else if (code >= 48 && code <= 57) {
        hasRow = true;
        row = row * 10 + code - 48;
        if (row > limits.rows)
          invalid('XLSX named-range row exceeds limits');
      } else if (hasRow && hasColumn && character !== '$') break;
    }
    if (!hasRow || !hasColumn) return null;
    if (row < 1) invalid('XLSX named-range row must be positive');
    return { row, column };
  }

  function inspectDefinedNameRanges(
    buffer: Buffer,
    budget: { namedCells: number; auxiliaryElements: number },
  ): void {
    const inspectText = (name: string | undefined, ranges: string) => {
      // WorkbookXform removes these names before DefinedNames.model: print
      // titles may legitimately contain whole-row/column references.
      const printName =
        name === '_xlnm.Print_Area' || name === '_xlnm.Print_Titles';
      const inspectRange = (range: string) => {
        if (printName) return;
        // DefinedNames.model ignores ordinary formula/constant/bare-cell names
        // unless its native dollar-coordinate marker is present.
        if (
          !/[$](\w+)[$](\d+)(:[$](\w+)[$](\d+))?/.test(
            range.slice(range.lastIndexOf('!') + 1),
          )
        )
          return;
        const reference =
          /(?:(?:(?:'((?:[^']|'')*)')|([^'^ !]*))!)?(.*)/.exec(range)?.[3] ?? '';
        const addresses = reference.split(':');
        if (addresses.length === 1 && reference.startsWith('#')) return;
        const first = nativeNamedRangeAddress(addresses[0]!);
        const last = nativeNamedRangeAddress(addresses[1] ?? addresses[0]!);
        if (!first || !last) return;
        budget.namedCells +=
          (Math.abs(last.row - first.row) + 1) *
          (Math.abs(last.column - first.column) + 1);
        if (budget.namedCells > limits.cells)
          invalid('XLSX named-range cell graph exceeds limits');
      };
      let quoted = false;
      let start = 0;
      for (let index = 0; index < ranges.length; index += 1) {
        if (ranges[index] === "'") quoted = !quoted;
        if (
          ranges[index] === ',' ||
          ranges[index] === ':' ||
          ranges[index] === '!'
        ) {
          // Native range extraction/decoding splits these delimiters into arrays,
          // including print-name inputs later removed from the cell model.
          if (++budget.auxiliaryElements > limits.cells)
            invalid('XLSX named-range model work exceeds limits');
        }
        if (ranges[index] === ',') {
          // Native extractRanges splits every comma before joining quoted sheet
          // names. Bound that auxiliary work without changing quoted semantics.
          if (!quoted) {
            inspectRange(ranges.slice(start, index));
            start = index + 1;
          }
        }
      }
      inspectRange(ranges.slice(start));
    };

    // The installed ExcelJS parse-sax forwards opentag/text/closetag, but not
    // comment/CDATA events. Tokenize before looking for a closing definedName:
    // literal markup inside those inert tokens cannot terminate the real node.
    const xml = buffer.toString('utf8');
    let active: { name: string | undefined; text: string[] } | null = null;
    let offset = 0;
    while (offset < xml.length) {
      if (xml[offset] !== '<') {
        const next = xml.indexOf('<', offset);
        const end = next < 0 ? xml.length : next;
        if (active) {
          // DefinedNameXform materializes each forwarded text event in an array.
          if (++budget.auxiliaryElements > limits.cells)
            invalid('XLSX named-range model work exceeds limits');
          active.text.push(decodeXmlText(xml.slice(offset, end)));
        }
        offset = end;
        continue;
      }
      let terminator: string | undefined;
      if (xml.startsWith('<!--', offset)) terminator = '-->';
      else if (xml.startsWith('<![CDATA[', offset)) terminator = ']]>';
      else if (xml.startsWith('<?', offset)) terminator = '?>';
      if (terminator) {
        const end = xml.indexOf(terminator, offset + 2);
        if (end < 0) invalid('Unterminated XLSX XML token');
        offset = end + terminator.length;
        continue;
      }
      let end = offset + 1;
      let quote: string | null = null;
      for (; end < xml.length; end += 1) {
        const character = xml[end];
        if (quote) {
          if (character === quote) quote = null;
        } else if (character === '"' || character === "'") quote = character;
        else if (character === '>') break;
      }
      if (end === xml.length) invalid('Unterminated XLSX XML tag');
      const tag = /^\/?([\w:.-]+)\b([\s\S]*)$/.exec(xml.slice(offset + 1, end));
      // OOXML definedName contains text, not child elements. Native Xform ends
      // its model at any real child close event, so refuse that malformed shape
      // instead of combining text past the native model boundary.
      if (active && (xml[offset + 1] !== '/' || tag?.[1] !== 'definedName'))
        invalid('XLSX defined names must contain text only');
      if (tag?.[1] === 'definedName') {
        if (xml[offset + 1] === '/') {
          if (active) inspectText(active.name, active.text.join(''));
          active = null;
        } else {
          active = { name: xmlAttribute(tag[2]!, 'name'), text: [] };
          if (/\/\s*$/.test(tag[2]!)) {
            inspectText(active.name, '');
            active = null;
          }
        }
      }
      offset = end + 1;
    }
  }


  const entries = zipEntries(buffer);
  // Content types declare XML parts whose extension is not necessarily .xml.
  // DOCX visits this small required part first, without changing generic order.
  if (docx) entries.sort((a, b) => Number(b.name === '[Content_Types].xml') - Number(a.name === '[Content_Types].xml'));
  const budget = {
    rows: 0,
    cells: 0,
    mergedCells: 0,
    auxiliaryElements: 0,
    namedCells: 0,
  };
  let expanded = 0;
  for (const entry of entries) {
    checkDocxBudget();
    const bytes = await expandEntry(
      buffer,
      entry,
      limits.expandedBytes - expanded,
    );
    expanded += bytes.length;
    // Generic uploaded Office documents require actual container integrity.
    // Existing XLSX import admission and its public policy remain unchanged.
    if (!inspectModels) {
      let crc: number;
      if (docx) {
        let value = 0xffffffff;
        for (let start = 0; start < bytes.length; start += 65_536) {
          checkDocxBudget();
          for (const byte of bytes.subarray(start, start + 65_536))
            value = (value >>> 8) ^ crcTable[(value ^ byte) & 0xff]!;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        crc = (value ^ 0xffffffff) >>> 0;
      } else crc = zipFilenameCrc32(bytes);
      if (crc !== entry.crc) invalid('Office ZIP entry CRC does not match its bytes');
    }
    if (docx) {
      checkDocxBudget();
      await docx.visit(entry.name, bytes);
      checkDocxBudget();
    }
    if (!inspectModels) continue;
    if (isNativeWorksheetPart(entry.name)) inspectWorksheet(bytes, budget);
    if (isParsedNativeXmlPart(entry.name))
      inspectAuxiliaryModelElements(bytes, budget);
    if (entry.name === 'xl/workbook.xml')
      inspectDefinedNameRanges(bytes, budget);
  }
}
