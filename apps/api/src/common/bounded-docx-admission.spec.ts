import zlib from 'node:zlib';
import { deflateRawSync } from 'node:zlib';
import { admitBoundedDocx, DOCX_LIMITS } from './bounded-docx-admission';
import { admitBoundedOfficeZip, admitBoundedXlsx } from './bounded-xlsx-admission';

// Node exposes createInflateRaw through a readonly descriptor. Wrap that one
// binding in a writable module property; every call still uses the real codec.
jest.mock('node:zlib', () => {
  const native = jest.requireActual<typeof import('node:zlib')>('node:zlib');
  return {
    ...native,
    createInflateRaw: (options?: import('node:zlib').ZlibOptions) => native.createInflateRaw(options),
  };
});

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
interface Entry {
  name: string; data: Buffer; declared?: number; deflate?: boolean; crc?: number;
  localName?: string; extra?: Buffer;
}
function crc32(data: Buffer): number {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function zip(entries: Entry[]): Buffer {
  const parts: Buffer[] = []; const directory: Buffer[] = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name); const localName = Buffer.from(entry.localName ?? entry.name);
    const data = entry.deflate ? deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30 + localName.length);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8); local.writeUInt32LE(entry.crc ?? crc32(entry.data), 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(entry.declared ?? entry.data.length, 22);
    local.writeUInt16LE(localName.length, 26); localName.copy(local, 30);
    const extra = entry.extra ?? Buffer.alloc(0);
    const central = Buffer.alloc(46 + name.length + extra.length);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.deflate ? 8 : 0, 10); central.writeUInt32LE(entry.crc ?? crc32(entry.data), 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(entry.declared ?? entry.data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42); name.copy(central, 46); extra.copy(central, 46 + name.length);
    parts.push(local, data); directory.push(central); offset += local.length + data.length;
  }
  const central = Buffer.concat(directory); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}
function parts(main: string | Buffer, extra: Entry[] = []): Entry[] {
  return [
    { name: '[Content_Types].xml', data: Buffer.from(`<Types xmlns="${TYPES}"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`) },
    { name: '_rels/.rels', data: Buffer.from(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`) },
    { name: 'word/document.xml', data: Buffer.isBuffer(main) ? main : Buffer.from(main) },
    ...extra,
  ];
}
const document = (body: string) => `<w:document xmlns:w="${WORD}"><w:body>${body}</w:body></w:document>`;
const limits = { uploadBytes: 25 * 1024 * 1024, zipEntries: 2000, expandedBytes: 100 * 1024 * 1024, expansionRatio: 100 };

// Literal fixtures match .local/feat066-u22-docx-work/causal-resource-red.spec.ts.
// Root observed the original generic Office admission resolving all three.
describe('DOCX pre-extraction resource regression', () => {
  it.each([
    ['depth', document('<w:p>'.repeat(65) + '</w:p>'.repeat(65))],
    ['elements', document('<w:p/>'.repeat(200_001))],
    ['DTD', '<!DOCTYPE document [<!ENTITY secret "quantity">]>' + document('<w:p/>')],
  ])('refuses %s before native text construction', async (_name, xml) => {
    await expect(admitBoundedDocx(zip(parts(xml)))).rejects.toThrow();
  });
});

describe('Bounded DOCX ZIP/XML admission', () => {
  // Byte-boundary cases admit limit-sized parts. Admission also has a 15s time budget on
  // performance.now; with other checks running on this machine a limit-sized admission exceeded it
  // and the "at the boundary" case failed with operation_budget. These cases freeze that clock, so
  // only bytes decide; each part's real inflate timer still gets the full 15s.
  const bytesOnly = async (work: () => Promise<void>) => {
    const now = performance.now();
    const frozen = jest.spyOn(performance, 'now').mockReturnValue(now);
    try { await work(); } finally { frozen.mockRestore(); }
  };
  it('admits ordinary routing with comments, quote-aware attributes and a strict Word namespace', async () => {
    const bytes = zip(parts('<?xml version="1.0" encoding="UTF-8"?>' + document('<w:p a="&gt;"> <!--inert--> <w:r><w:t>A&amp;B</w:t></w:r></w:p>').replace(WORD, 'http://purl.oclc.org/ooxml/wordprocessingml/main')));
    const admitted = await admitBoundedDocx(bytes);
    expect(admitted.nativeCoverage).toBe('complete');
    const literals: string[] = [];
    await admitted.walkMain((token) => { if (token.type === 'text') literals.push(token.text); });
    expect(literals.join('')).toContain('A&B');
  });
  it.each([
    ['CRC mismatch', () => zip(parts(document(''), [{ name: 'word/media/fixture', data: Buffer.from('original'), crc: 0 }]))],
    ['false actual expansion', () => zip(parts(document(''), [{ name: 'word/media/fixture', data: Buffer.alloc(200_000, 'A'), deflate: true, declared: 1 }]))],
    ['declared ratio', () => zip(parts(document(''), [{ name: 'word/media/fixture', data: Buffer.alloc(200_000, 'A'), deflate: true }]))],
    ['expanded total', () => zip(parts(document(''), [{ name: 'word/media/fixture', data: Buffer.from('x'), declared: limits.expandedBytes + 1 }]))],
    ['duplicate name', () => zip(parts(document(''), [{ name: 'word/document.xml', data: Buffer.from(document('')) }]))],
    ['unsafe path', () => zip(parts(document(''), [{ name: '../outside.xml', data: Buffer.from('<x/>') }]))],
    ['local/central name disagreement', () => zip(parts(document('')).map((entry) => entry.name === 'word/document.xml' ? { ...entry, localName: 'word/alias.xml' } : entry))],
    ['truncated directory', () => zip(parts(document(''))).subarray(0, -1)],
    ['encrypted CFB', () => Buffer.from('d0cf11e0a1b11ae1', 'hex')],
  ] as const)('refuses %s without returning an admitted text visitor', async (_case, make) => {
    await expect(admitBoundedDocx(make())).rejects.toMatchObject({ name: 'DocxAdmissionError' });
  });
  it('rejects effective-name Unicode aliases and local header metadata disagreement', async () => {
    const raw = Buffer.from('word/alias.xml'); const alias = Buffer.from('word/document.xml');
    const extra = Buffer.alloc(9 + alias.length); extra.writeUInt16LE(0x7075); extra.writeUInt16LE(5 + alias.length, 2);
    extra[4] = 1; extra.writeUInt32LE(crc32(raw), 5); alias.copy(extra, 9);
    await expect(admitBoundedDocx(zip(parts(document(''), [{ name: raw.toString(), data: Buffer.from('<x/>'), extra }])))).rejects.toMatchObject({ reason: 'invalid_zip' });
    const bytes = zip(parts(document(''))); bytes.writeUInt32LE(123, 18);
    await expect(admitBoundedDocx(bytes)).rejects.toMatchObject({ reason: 'invalid_zip' });
  });
  it('admits exactly 2000 entries and refuses entry 2001 including media', async () => {
    const base = parts(document(''));
    const extra = Array.from({ length: DOCX_LIMITS.zipEntries - base.length }, (_, index) => ({ name: `word/media/${index}`, data: Buffer.alloc(0) }));
    await expect(admitBoundedDocx(zip([...base, ...extra]))).resolves.toMatchObject({ nativeCoverage: 'partial' });
    await expect(admitBoundedDocx(zip([...base, ...extra, { name: 'word/media/last', data: Buffer.alloc(0) }]))).rejects.toMatchObject({ outcome: 'resource_limit' });
  });
  it('checks depth, aggregate element and attribute exact boundaries before native extraction', async () => {
    await expect(admitBoundedDocx(zip(parts(document('<w:p>'.repeat(62) + '</w:p>'.repeat(62)))))).resolves.toBeDefined();
    await expect(admitBoundedDocx(zip(parts(document('<w:p>'.repeat(63) + '</w:p>'.repeat(63)))))).rejects.toMatchObject({ reason: 'depth_limit' });
    // CT 2 + root relationships 2 + document/body 2 leaves 199994 elements.
    await expect(admitBoundedDocx(zip(parts(document('<w:p/>'.repeat(199_994)))))).resolves.toBeDefined();
    await expect(admitBoundedDocx(zip(parts(document('<w:p/>'.repeat(199_995)))))).rejects.toMatchObject({ reason: 'element_limit' });
    const attributes = Array.from({ length: 65 }, (_, index) => ` a${index}="x"`);
    await expect(admitBoundedDocx(zip(parts(document(`<w:p${attributes.slice(0, 64).join('')}/>`))))).resolves.toBeDefined();
    await expect(admitBoundedDocx(zip(parts(document(`<w:p${attributes.join('')}/>`))))).rejects.toMatchObject({ reason: 'attribute_limit' });
  });
  it('enforces markup bytes and part bytes at boundary and boundary+1', () => bytesOnly(async () => {
    const tag = (extra: number) => `<w:p a="${'x'.repeat(DOCX_LIMITS.markupBytes - Buffer.byteLength('<w:p a=""/>') + extra)}"/>`;
    await expect(admitBoundedDocx(zip(parts(document(tag(0)))))).resolves.toBeDefined();
    await expect(admitBoundedDocx(zip(parts(document(tag(1)))))).rejects.toMatchObject({ reason: 'markup_limit' });
    const empty = document('');
    const main = document(' '.repeat(DOCX_LIMITS.xmlPartBytes - Buffer.byteLength(empty)));
    await expect(admitBoundedDocx(zip(parts(main)))).resolves.toBeDefined();
    await expect(admitBoundedDocx(zip(parts(main + ' ')))).rejects.toMatchObject({ reason: 'xml_part_limit' });
  }));
  it('bounds aggregate XML bytes and content-type-declared XML with nonstandard extensions', () => bytesOnly(async () => {
    const base = parts(document(''));
    const baseBytes = base.reduce((sum, entry) => sum + entry.data.length, 0);
    const auxiliary = (length: number) => Buffer.from(`<x>${' '.repeat(length - 7)}</x>`);
    const extra = Array.from({ length: 3 }, (_, index) => ({ name: `word/aux${index}.xml`, data: auxiliary(DOCX_LIMITS.xmlPartBytes) }));
    extra.push({ name: 'word/aux3.xml', data: auxiliary(DOCX_LIMITS.xmlTotalBytes - baseBytes - 3 * DOCX_LIMITS.xmlPartBytes) });
    await expect(admitBoundedDocx(zip([...base, ...extra]))).resolves.toBeDefined();
    extra[3]!.data = Buffer.concat([extra[3]!.data, Buffer.from(' ')]);
    await expect(admitBoundedDocx(zip([...base, ...extra]))).rejects.toMatchObject({ reason: 'xml_total_limit' });
    const declared = parts(document(''), [{ name: 'word/alternate.data', data: Buffer.alloc(DOCX_LIMITS.xmlPartBytes + 1, ' ') }]);
    declared[0]!.data = Buffer.from(declared[0]!.data.toString().replace('</Types>', '<Override PartName="/word/alternate.data" ContentType="application/xml"/></Types>'));
    await expect(admitBoundedDocx(zip(declared))).rejects.toMatchObject({ reason: 'xml_part_limit' });
    // Compresses several limit-sized XML parts: 8-15s alone, over 30s while other checks ran.
  }), 120_000);
  it.each([
    '<!DOCTYPE document [<!ENTITY value "X">]>' + document(''),
    document('<w:p><w:r><w:t>&custom;</w:t></w:r></w:p>'),
    document('<w:p><w:r><w:t>&#0;</w:t></w:r></w:p>'),
    document('<w:p><w:r><w:t>&#xD800;</w:t></w:r></w:p>'),
    document('<w:p><w:r><w:t>&bad</w:t></w:r></w:p>'),
    document('<w:p></w:r>'),
    document('<w:p a="x" a="y"/>'),
    document('<unbound:p/>'),
    document('<w:p><!--invalid--comment--></w:p>'),
    document('<w:p><!--invalid---></w:p>'),
    document('<w:p></ w:p>'),
    document('<w:p><w:r><w:t>]]></w:t></w:r></w:p>'),
  ])('rejects malformed XML/entities before extraction: %s', async (xml) => {
    await expect(admitBoundedDocx(zip(parts(xml)))).rejects.toMatchObject({ reason: 'invalid_xml' });
  });
  it('refuses malformed UTF8, UTF16 and non-UTF8 XML declarations explicitly', async () => {
    for (const data of [Buffer.concat([Buffer.from(document('')), Buffer.from([0xc0, 0xaf])]), Buffer.from(document(''), 'utf16le'), Buffer.from('<?xml version="1.0" encoding="windows-1251"?>' + document(''))])
      await expect(admitBoundedDocx(zip(parts(data)))).rejects.toMatchObject({ outcome: expect.stringMatching(/unsupported|failed/) });
  });
  it('admits all auxiliary XML before exposing the main-document text visitor', async () => {
    for (const data of [Buffer.from('<!DOCTYPE x [<!ENTITY e "bad">]><x/>'), Buffer.from([0xff])]) {
      await expect(admitBoundedDocx(zip(parts(document('<w:p><w:r><w:t>eligible only after admission</w:t></w:r></w:p>'), [
        { name: 'word/header1.xml', data },
      ])))).rejects.toMatchObject({ name: 'DocxAdmissionError' });
    }
  });
  it.each(['\u00a0', '\u0085', '\u2003', '\u2028', '\ufeff'])('refuses non-XML S whitespace in main and auxiliary XML grammar: %j', async (space) => {
    const malformed = [
      document('') + space,
      document(`<w:p${space} a="x"/>`),
      document(`<w:p a${space}="x"/>`),
      document(`<w:p a="x"${space}/>`),
      document(`<w:p></w:p${space}>`),
      `<?xml${space}version="1.0"?>` + document(''),
      `<?xml version${space}="1.0"?>` + document(''),
      `<?target${space}?>` + document(''),
    ];
    for (const xml of malformed) await expect(admitBoundedDocx(zip(parts(xml)))).rejects.toMatchObject({ reason: 'invalid_xml' });
    for (const xml of [`<x/>${space}`, `<x${space} a="x"/>`, `<?xml${space}version="1.0"?><x/>`, `<?target${space}?><x/>`])
      await expect(admitBoundedDocx(zip(parts(document(''), [{ name: 'word/header1.xml', data: Buffer.from(xml) }])))).rejects.toMatchObject({ reason: 'invalid_xml' });
  });
  it('allows only literal XML S outside the root and preserves Unicode whitespace inside text/quoted attributes/comments', async () => {
    await expect(admitBoundedDocx(zip(parts(document('') + '&#32;')))).rejects.toMatchObject({ reason: 'invalid_xml' });
    await expect(admitBoundedDocx(zip(parts(` \t\r\n<!--\u00a0--><?xml-stylesheet \u00a0?>` + document('<w:p a="\u00a0"><w:r><w:t>A\u00a0B</w:t></w:r></w:p>') + ' \t\r\n')))).resolves.toBeDefined();
  });
  it('refuses ambiguous main part/content-type/relationship routing', async () => {
    const variants = [
      parts(document('')).filter((entry) => entry.name !== '_rels/.rels'),
      parts(document('')).map((entry) => entry.name === '_rels/.rels' ? { ...entry, data: Buffer.from(entry.data.toString().replace('Target="word/document.xml"', 'Target="word/other.xml"')) } : entry),
      parts(document('')).map((entry) => entry.name === '[Content_Types].xml' ? { ...entry, data: Buffer.from(entry.data.toString().replace('.document.main+xml', '.template.main+xml')) } : entry),
      parts(document('').replace('<w:body></w:body>', '')),
      parts(document('').replace('</w:body>', '</w:body><w:body/>')),
    ];
    for (const entries of variants) await expect(admitBoundedDocx(zip(entries))).rejects.toMatchObject({ outcome: 'unsupported', reason: 'unsupported_routing' });
  });
  it('observes cancellation during XML batches without returning an admitted visitor', async () => {
    const controller = new AbortController();
    const admitted = await admitBoundedDocx(zip(parts(document('<w:p/>'.repeat(30_000)))), { signal: controller.signal });
    const pending = admitted.walkMain(() => undefined);
    setImmediate(() => controller.abort());
    await expect(pending).rejects.toMatchObject({ reason: 'operation_budget', outcome: 'resource_limit' });
  });
  it('does not restart the caller deadline when the admitted XML enters extraction', async () => {
    const admitted = await admitBoundedDocx(zip(parts(document(''))), { remainingBudgetMs: 500 });
    await new Promise<void>((resolve) => setTimeout(resolve, 510));
    await expect(admitted.walkMain(() => undefined)).rejects.toMatchObject({ reason: 'operation_budget' });
  });
  it('destroys the active real inflater on cancellation and releases its abort listener', async () => {
    const controller = new AbortController();
    const nativeInflate = zlib.createInflateRaw;
    let active: ReturnType<typeof nativeInflate> | undefined;
    let closed: Promise<void> | undefined;
    const spy = jest.spyOn(zlib, 'createInflateRaw').mockImplementation((options) => {
      active = nativeInflate(options);
      closed = new Promise<void>((resolve) => active!.once('close', resolve));
      active.once('data', () => controller.abort());
      return active;
    });
    const remove = jest.spyOn(controller.signal, 'removeEventListener');
    try {
      const entries = parts(document('<w:p/>'.repeat(2000))).map((entry) => entry.name === 'word/document.xml' ? { ...entry, deflate: true } : entry);
      // Varied attributes keep this real DEFLATE fixture below ratio100.
      entries[2]!.data = Buffer.from(document(Array.from({ length: 2000 }, (_, index) => `<w:p a="${index.toString(36)}"/>`).join('')));
      await expect(admitBoundedDocx(zip(entries), { signal: controller.signal })).rejects.toMatchObject({ reason: 'operation_budget' });
      expect(active).toBeDefined();
      await closed;
      expect(active!.destroyed).toBe(true);
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally { spy.mockRestore(); remove.mockRestore(); }
  });
  it('preserves generic Office and XLSX public behavior and original bytes', async () => {
    const office = zip([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/document.xml', data: Buffer.from('<document/>') }]);
    const xlsx = zip([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'xl/workbook.xml', data: Buffer.from('<workbook/>') }]);
    const copy = Buffer.from(office);
    await expect(admitBoundedOfficeZip(office, limits, 'word/document.xml', (message) => new Error(message))).resolves.toBeUndefined();
    await expect(admitBoundedXlsx(xlsx, { ...limits, rows: 100, columns: 100, cells: 100 }, (message) => new Error(message))).resolves.toBeUndefined();
    expect(office).toEqual(copy);
    const corruptOffice = Buffer.from(office); corruptOffice[office.indexOf('<Types/>')] = 0x78;
    await expect(admitBoundedOfficeZip(corruptOffice, limits, 'word/document.xml', (message) => new Error(message))).rejects.toThrow(/CRC/);
  });
});
